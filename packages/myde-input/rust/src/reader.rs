use std::collections::HashMap;
use std::io;
use std::os::fd::{AsRawFd, OwnedFd, RawFd};
use std::path::Path;

use nix::sys::epoll::{Epoll, EpollEvent, EpollFlags};

use crate::access::{DeviceAccess, TakenDevice};

/// 输入事件（与 Linux input_event 结构对应）
#[derive(Debug, Clone)]
pub struct RawInputEvent {
    pub path: String,
    pub event_type: u16,
    pub code: u16,
    pub value: i32,
    pub timestamp_sec: i64,
    pub timestamp_usec: i64,
}

/// 键盘 LED 状态
#[derive(Debug, Clone, Copy)]
pub struct LedState {
    pub caps_lock: bool,
    pub num_lock: bool,
}

// evdev 输出事件的常量（内核 uapi/linux/input-event-codes.h）
const EV_SYN: u16 = 0x00;
const EV_LED: u16 = 0x11;
const SYN_REPORT: u16 = 0x00;
const LED_NUML: u16 = 0x00;
const LED_CAPSL: u16 = 0x01;

/// 内核 `struct input_event`；给设备写 EV_LED 时按这个结构发
#[repr(C)]
#[derive(Clone, Copy)]
struct InputEvent {
    time: libc::timeval,
    event_type: u16,
    code: u16,
    value: i32,
}

/// CapsLock/NumLock 的 EV_LED 事件；末尾补 SYN_REPORT 让内核立即应用
fn led_events(leds: LedState) -> [InputEvent; 3] {
    let time = unsafe { std::mem::zeroed::<libc::timeval>() };
    let event = |event_type, code, value| InputEvent {
        time,
        event_type,
        code,
        value,
    };
    [
        event(EV_LED, LED_CAPSL, i32::from(leds.caps_lock)),
        event(EV_LED, LED_NUML, i32::from(leds.num_lock)),
        event(EV_SYN, SYN_REPORT, 0),
    ]
}

/// 写 EV_LED 事件设置设备灯；fd 必须是可写的 evdev fd
fn write_leds(fd: RawFd, leds: LedState) -> io::Result<()> {
    let events = led_events(leds);
    let bytes = unsafe {
        std::slice::from_raw_parts(
            events.as_ptr().cast::<u8>(),
            std::mem::size_of_val(&events),
        )
    };
    let written = unsafe { libc::write(fd, bytes.as_ptr().cast(), bytes.len()) };
    if written < 0 {
        return Err(io::Error::last_os_error());
    }
    if written as usize != bytes.len() {
        return Err(io::Error::new(
            io::ErrorKind::WriteZero,
            "LED 事件没有写完",
        ));
    }
    Ok(())
}

struct OpenDevice {
    fd: OwnedFd,
    path: String,
    major: u32,
    minor: u32,
    /// logind 暂停中：fd 还在，但不在 epoll 里，不能读（否则会读走别的会话的输入）
    paused: bool,
}

/// 读取时发现已被拔出的设备（major/minor 供 logind 归还设备）
pub struct RemovedDevice {
    pub path: String,
    pub major: u32,
    pub minor: u32,
}

/// 一次等待/读取的结果
pub struct ReadOutcome {
    pub events: Vec<RawInputEvent>,
    pub removed: Vec<RemovedDevice>,
    pub errors: Vec<String>,
}

/// 多设备事件读取器
pub struct EventReader {
    epoll: Epoll,
    devices: HashMap<RawFd, OpenDevice>,
    by_path: HashMap<String, RawFd>,
}

impl EventReader {
    /// 创建新的事件读取器
    pub fn new() -> Result<Self, String> {
        let epoll =
            Epoll::new(nix::sys::epoll::EpollCreateFlags::empty()).map_err(|e| format!("创建 epoll 失败: {}", e))?;

        Ok(EventReader {
            epoll,
            devices: HashMap::new(),
            by_path: HashMap::new(),
        })
    }

    /// 添加设备到监听列表（logind 暂停状态下只持有 fd，不注册 epoll）
    pub fn add_device(&mut self, access: &mut DeviceAccess, path: &str) -> Result<(), String> {
        if self.by_path.contains_key(path) {
            return Ok(());
        }
        let taken: TakenDevice = access.open(Path::new(path))?;
        let raw = taken.fd.as_raw_fd();
        if !taken.paused {
            let event = EpollEvent::new(EpollFlags::EPOLLIN, raw as u64);
            self.epoll
                .add(&taken.fd, event)
                .map_err(|e| format!("epoll_ctl 添加失败: {}", e))?;
        }
        self.devices.insert(
            raw,
            OpenDevice {
                fd: taken.fd,
                path: path.to_string(),
                major: taken.major,
                minor: taken.minor,
                paused: taken.paused,
            },
        );
        self.by_path.insert(path.to_string(), raw);
        Ok(())
    }

    /// 移除设备
    pub fn remove_device(&mut self, access: &mut DeviceAccess, path: &str) {
        let Some(raw) = self.by_path.remove(path) else {
            return;
        };
        if let Some(device) = self.devices.remove(&raw) {
            let _ = self.epoll.delete(&device.fd);
            access.release(device.major, device.minor);
        }
    }

    /// logind: 会话切走，暂停读取（保留 fd，等 ResumeDevice）
    pub fn pause_device(&mut self, path: &str) {
        let Some(raw) = self.by_path.get(path).copied() else {
            return;
        };
        if let Some(device) = self.devices.get_mut(&raw) {
            if !device.paused {
                let _ = self.epoll.delete(&device.fd);
                device.paused = true;
            }
        }
    }

    /// logind: 会话切回，换上新 fd 继续读取
    pub fn resume_device(&mut self, access: &mut DeviceAccess, path: &str, fd: OwnedFd) {
        let Some(raw) = self.by_path.get(path).copied() else {
            // 没有在读取的设备：直接丢弃新 fd（由 logind 收回）
            return;
        };
        let Some(old) = self.devices.remove(&raw) else {
            return;
        };
        let _ = self.epoll.delete(&old.fd);
        let new_raw = fd.as_raw_fd();
        let event = EpollEvent::new(EpollFlags::EPOLLIN, new_raw as u64);
        if let Err(e) = self.epoll.add(&fd, event) {
            // 注册失败就放弃这个设备，避免留下半死状态
            access.release(old.major, old.minor);
            self.by_path.remove(path);
            eprintln!("恢复设备 {path} 失败: {e}");
            return;
        }
        self.by_path.insert(path.to_string(), new_raw);
        self.devices.insert(
            new_raw,
            OpenDevice {
                fd,
                path: path.to_string(),
                major: old.major,
                minor: old.minor,
                paused: false,
            },
        );
    }

    /// 等待事件并批量读取（阻塞，带超时）
    ///
    /// 读取时遇到 ENODEV 说明设备已被拔出：从 epoll 和映射表里摘掉并放进
    /// `removed`，由调用方归还 logind 设备并通知上层。
    pub fn wait_events(&mut self, timeout_ms: i32) -> Result<ReadOutcome, String> {
        let mut events = [EpollEvent::empty(); 16];

        // timeout: -1 = 无限等待, 0 = 立即返回, >0 = 等待毫秒数
        let timeout: isize = if timeout_ms < 0 { -1 } else { timeout_ms as isize };

        let nfds = self
            .epoll
            .wait(&mut events, timeout)
            .map_err(|e| format!("epoll_wait 失败: {}", e))?;

        let mut outcome = ReadOutcome {
            events: Vec::new(),
            removed: Vec::new(),
            errors: Vec::new(),
        };
        if nfds == 0 {
            return Ok(outcome);
        }

        let mut gone = Vec::new();
        for ev in &events[..nfds] {
            let fd = ev.data() as RawFd;
            let Some(device) = self.devices.get(&fd) else {
                continue;
            };
            // 批量读取该 fd 当前可用的所有事件（每次最多读 64 个 input_event = 1536 字节）
            let mut buf = [0u8; 24 * 64];
            loop {
                let ret = unsafe { libc::read(fd, buf.as_mut_ptr() as *mut libc::c_void, buf.len()) };
                if ret < 0 {
                    let errno = nix::errno::Errno::last();
                    match errno {
                        nix::errno::Errno::EAGAIN => break,
                        // 设备已拔出（或 fd 已失效）
                        nix::errno::Errno::ENODEV
                        | nix::errno::Errno::ENXIO
                        | nix::errno::Errno::EBADF => {
                            gone.push(fd);
                            break;
                        }
                        _ => {
                            outcome.errors.push(format!("读取 {} 事件失败: {}", device.path, errno));
                            break;
                        }
                    }
                }
                if ret == 0 {
                    break;
                }

                let count = (ret as usize) / 24;
                for i in 0..count {
                    let chunk = &buf[i * 24..(i + 1) * 24];
                    let sec = i64::from_ne_bytes(chunk[0..8].try_into().unwrap());
                    let usec = i64::from_ne_bytes(chunk[8..16].try_into().unwrap());
                    let event_type = u16::from_ne_bytes(chunk[16..18].try_into().unwrap());
                    let code = u16::from_ne_bytes(chunk[18..20].try_into().unwrap());
                    let value = i32::from_ne_bytes(chunk[20..24].try_into().unwrap());
                    outcome.events.push(RawInputEvent {
                        path: device.path.clone(),
                        event_type,
                        code,
                        value,
                        timestamp_sec: sec,
                        timestamp_usec: usec,
                    });
                }

                if (ret as usize) < buf.len() {
                    break;
                }
            }
        }

        for fd in gone {
            if let Some(device) = self.devices.remove(&fd) {
                let _ = self.epoll.delete(&device.fd);
                self.by_path.remove(&device.path);
                outcome.removed.push(RemovedDevice {
                    path: device.path,
                    major: device.major,
                    minor: device.minor,
                });
            }
        }

        Ok(outcome)
    }

    /// 设置键盘 LED；`paths` 缺省表示所有正在读取的设备。
    ///
    /// 直接打开的设备可能只有读权限（只读 fd），logind 返回的 fd 可写；
    /// 写不进去时静默跳过，不影响读事件。
    pub fn set_leds(&mut self, leds: LedState, paths: Option<&[String]>) -> Vec<String> {
        let fds: Vec<RawFd> = match paths {
            Some(paths) => paths
                .iter()
                .filter_map(|path| self.by_path.get(path).copied())
                .collect(),
            None => self.devices.keys().copied().collect(),
        };

        let mut errors = Vec::new();
        for fd in fds {
            let Some(device) = self.devices.get(&fd) else {
                continue;
            };
            // 暂停中的 fd 已被 logind 撤销，等 Resume 后再补
            if device.paused {
                continue;
            }
            match write_leds(fd, leds) {
                Ok(()) => {}
                // 只读 fd（设备没有写权限）或设备已被拔出：忽略
                Err(e)
                    if e.raw_os_error() == Some(libc::EBADF)
                        || e.raw_os_error() == Some(libc::ENODEV) => {}
                Err(e) => errors.push(format!("设置 {} LED 失败: {e}", device.path)),
            }
        }
        errors
    }

    /// 获取当前监听的设备列表
    #[allow(dead_code)]
    pub fn get_devices(&self) -> Vec<String> {
        self.devices.values().map(|d| d.path.clone()).collect()
    }

    /// 关闭所有设备
    pub fn close(&mut self, access: &mut DeviceAccess) {
        for (_, device) in self.devices.drain() {
            let _ = self.epoll.delete(&device.fd);
            access.release(device.major, device.minor);
        }
        self.by_path.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn led_events_match_evdev_layout() {
        let events = led_events(LedState {
            caps_lock: true,
            num_lock: false,
        });
        // 与内核 struct input_event 一致：timeval + u16 type + u16 code + i32 value
        assert_eq!(
            std::mem::size_of::<InputEvent>(),
            std::mem::size_of::<libc::timeval>() + 8
        );
        let summary: Vec<(u16, u16, i32)> = events
            .iter()
            .map(|e| (e.event_type, e.code, e.value))
            .collect();
        assert_eq!(
            summary,
            vec![
                (EV_LED, LED_CAPSL, 1),
                (EV_LED, LED_NUML, 0),
                (EV_SYN, SYN_REPORT, 0),
            ]
        );
    }
}

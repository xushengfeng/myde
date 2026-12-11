//! 屏幕颜色处理：能力探测、数据校验、DRM 硬件属性下发与 blob 编码。
//!
//! 处理链（按上屏顺序）：3D LUT（渲染器）→ 硬件 CTM → 硬件 gamma LUT。
//! 3D LUT 没有标准 DRM 属性，由 `drm.rs` 在合成时用着色器实现；CTM / gamma
//! 通过 CRTC 的 `CTM` / `GAMMA_LUT` 原子属性直接写硬件。

use std::os::unix::io::AsFd;

use anyhow::{bail, Context};
use smithay::backend::drm::DrmDeviceFd;
use smithay::reexports::drm::control::{
    atomic::AtomicModeReq, crtc, property, AtomicCommitFlags, Device as DrmControlDevice,
};

use crate::protocol::{ColorGamma, ScreenColor, ScreenColorCaps};

/// 3D LUT 尺寸上限。48³×3 个浮点转成 JSON 已约 3MB，再大容易撞上
/// socket 的 10MB 消息上限；常见 LUT 是 17/33。
pub const MAX_LUT3D_SIZE: u32 = 48;

/// 硬件 gamma LUT 条目数上限（1M 条 = 8MB blob），防止异常属性值把内存打爆。
const MAX_GAMMA_LUT_SIZE: u64 = 1 << 20;
/// gamma LUT 输入条目上限，避免异常数据撑爆校验/重采样。
pub const MAX_GAMMA_ENTRIES: usize = 65536;

/// CRTC 上和颜色相关的硬件属性。后端启动时探测一次。
#[derive(Debug, Clone, Default)]
pub struct CrtcColorProps {
    pub gamma: Option<property::Handle>,
    pub ctm: Option<property::Handle>,
    /// 硬件 gamma LUT 条目数；0 表示没有 GAMMA_LUT
    pub gamma_size: u32,
}

impl CrtcColorProps {
    /// 读取 CRTC 属性表；查询失败当作不支持，不影响显示。
    pub fn detect(fd: &DrmDeviceFd, crtc: crtc::Handle) -> Self {
        let Ok(props) = fd.get_properties(crtc) else {
            return Self::default();
        };
        let mut out = Self::default();
        for (handle, value) in props.iter() {
            let Ok(info) = fd.get_property(*handle) else {
                continue;
            };
            match info.name().to_str().unwrap_or_default() {
                "GAMMA_LUT" => out.gamma = Some(*handle),
                "CTM" => out.ctm = Some(*handle),
                "GAMMA_LUT_SIZE" => {
                    // 用属性的**当前值**作为条目数，不能用 range 的 max：
                    // xe 上 GAMMA_LUT_SIZE 是 immutable range(0..u32::MAX)，
                    // 当前值才是 1024；按 max 分配会直接申请几十 GB。
                    let size = *value;
                    if (2..=MAX_GAMMA_LUT_SIZE).contains(&size) {
                        out.gamma_size = size as u32;
                    }
                }
                _ => {}
            }
        }
        if out.gamma.is_none() {
            out.gamma_size = 0;
        } else if out.gamma_size == 0 {
            // 少数驱动只暴露 GAMMA_LUT 而不暴露 SIZE，按传统 256 条处理
            out.gamma_size = 256;
        }
        out
    }

    pub fn caps(&self, lut3d: bool) -> ScreenColorCaps {
        ScreenColorCaps {
            gamma_lut_size: self.gamma_size,
            ctm: self.ctm.is_some(),
            lut3d,
        }
    }
}

/// 校验桌面下发的颜色数据。只做结构/范围检查，具体精度由下发时钳制。
pub fn validate_color(color: &ScreenColor, caps: &ScreenColorCaps) -> anyhow::Result<()> {
    if let Some(gamma) = &color.gamma {
        if caps.gamma_lut_size == 0 {
            bail!("该屏幕不支持硬件 gamma LUT");
        }
        validate_gamma(gamma)?;
    }
    if color.ctm.is_some() && !caps.ctm {
        bail!("该屏幕不支持硬件 CTM");
    }
    if let Some(ctm) = &color.ctm {
        if ctm.iter().any(|v| !v.is_finite()) {
            bail!("CTM 含非有限值");
        }
    }
    if let Some(lut) = &color.lut3d {
        if !caps.lut3d {
            bail!("该屏幕不支持 3D LUT");
        }
        let size = lut.size;
        if !(2..=MAX_LUT3D_SIZE).contains(&size) {
            bail!("3D LUT 尺寸 {} 超出范围 2..={MAX_LUT3D_SIZE}", size);
        }
        let expected = size as usize * size as usize * size as usize * 3;
        if lut.data.len() != expected {
            bail!(
                "3D LUT 数据长度 {} 与 size={} 不符（应为 {}）",
                lut.data.len(),
                size,
                expected
            );
        }
        if lut.data.iter().any(|v| !v.is_finite()) {
            bail!("3D LUT 含非有限值");
        }
    }
    Ok(())
}

pub fn validate_gamma(gamma: &ColorGamma) -> anyhow::Result<()> {
    let n = gamma.red.len();
    if !(2..=MAX_GAMMA_ENTRIES).contains(&n) {
        bail!("gamma LUT 条目数 {n} 超出范围 2..={MAX_GAMMA_ENTRIES}");
    }
    if gamma.green.len() != n || gamma.blue.len() != n {
        bail!("gamma LUT 三个通道长度不一致");
    }
    if gamma
        .red
        .iter()
        .chain(gamma.green.iter())
        .chain(gamma.blue.iter())
        .any(|v| !v.is_finite())
    {
        bail!("gamma LUT 含非有限值");
    }
    Ok(())
}

/// 把任意长度的 gamma LUT 线性重采样成硬件需要的 `size` 条，编码为
/// `struct drm_color_lut { red, green, blue, reserved }` 的 u16 数组。
pub fn gamma_blob_bytes(gamma: &ColorGamma, size: u32) -> Vec<u8> {
    let size = size.max(2) as usize;
    let mut out = Vec::with_capacity(size * 8);
    for i in 0..size {
        let t = i as f64 / (size - 1) as f64;
        let r = resample_channel(&gamma.red, t);
        let g = resample_channel(&gamma.green, t);
        let b = resample_channel(&gamma.blue, t);
        out.extend_from_slice(&r.to_ne_bytes());
        out.extend_from_slice(&g.to_ne_bytes());
        out.extend_from_slice(&b.to_ne_bytes());
        out.extend_from_slice(&0u16.to_ne_bytes());
    }
    out
}

fn resample_channel(lut: &[f32], t: f64) -> u16 {
    let n = lut.len();
    let pos = t * (n - 1) as f64;
    let index = pos.floor() as usize;
    let frac = pos - index as f64;
    let a = lut[index.min(n - 1)].clamp(0.0, 1.0) as f64;
    let b = lut[(index + 1).min(n - 1)].clamp(0.0, 1.0) as f64;
    ((a + (b - a) * frac) * 65535.0).round().clamp(0.0, 65535.0) as u16
}

/// 3×3 CTM → 9 个 s31.32（`v × 2³²`，行主序）。
pub fn ctm_blob_bytes(ctm: &[f64; 9]) -> Vec<u8> {
    const ONE: f64 = 4_294_967_296.0; // 2³²
    let mut out = Vec::with_capacity(9 * 8);
    for v in ctm {
        let fixed = (v.clamp(-8.0, 8.0) * ONE).round() as i64;
        out.extend_from_slice(&fixed.to_ne_bytes());
    }
    out
}

/// 创建 gamma/CTM blob 并原子下发，返回本次创建的 blob id（调用方负责在下次
/// 替换后销毁）。`None` 表示复位该阶段，写入 blob 0。
pub fn apply_color_props(
    fd: &DrmDeviceFd,
    crtc: crtc::Handle,
    props: &CrtcColorProps,
    color: &ScreenColor,
) -> anyhow::Result<(Option<u32>, Option<u32>)> {
    if props.gamma.is_none() && props.ctm.is_none() {
        bail!("该屏幕没有可用的颜色属性");
    }

    let mut gamma_blob = None;
    let mut ctm_blob = None;
    let result = (|| -> anyhow::Result<()> {
        if props.gamma.is_some() {
            if let Some(gamma) = &color.gamma {
                let bytes = gamma_blob_bytes(gamma, props.gamma_size);
                gamma_blob = Some(create_blob(fd, &bytes).context("创建 GAMMA_LUT blob 失败")?);
            }
        }
        if props.ctm.is_some() {
            if let Some(ctm) = &color.ctm {
                let bytes = ctm_blob_bytes(ctm);
                ctm_blob = Some(create_blob(fd, &bytes).context("创建 CTM blob 失败")?);
            }
        }

        // 属性提交和 page flip 可能短暂竞争；EBUSY 时让出 CPU 重试，
        // 不阻塞渲染线程太久。blob id 在重试间复用。
        let mut last_error = None;
        for _ in 0..3 {
            let mut request = AtomicModeReq::new();
            if let Some(prop) = props.gamma {
                request.add_property(
                    crtc,
                    prop,
                    property::Value::Blob(gamma_blob.unwrap_or(0) as u64),
                );
            }
            if let Some(prop) = props.ctm {
                request.add_property(
                    crtc,
                    prop,
                    property::Value::Blob(ctm_blob.unwrap_or(0) as u64),
                );
            }
            match fd.atomic_commit(AtomicCommitFlags::ALLOW_MODESET, request) {
                Ok(()) => {
                    last_error = None;
                    break;
                }
                Err(e) => {
                    last_error = Some(e);
                    std::thread::yield_now();
                }
            }
        }
        if let Some(e) = last_error {
            return Err(e).context("下发颜色属性失败");
        }
        Ok(())
    })();

    if let Err(error) = result {
        destroy_blobs(fd, [gamma_blob, ctm_blob]);
        return Err(error);
    }
    Ok((gamma_blob, ctm_blob))
}

fn create_blob(fd: &DrmDeviceFd, bytes: &[u8]) -> anyhow::Result<u32> {
    let mut data = bytes.to_vec();
    let blob = drm_ffi::mode::create_property_blob(fd.as_fd(), &mut data)?;
    Ok(blob.blob_id)
}

/// 销毁不再使用的 blob；失败只影响泄漏一个 id，不影响显示。
pub fn destroy_blobs(fd: &DrmDeviceFd, blobs: impl IntoIterator<Item = Option<u32>>) {
    for blob in blobs.into_iter().flatten() {
        let _ = drm_ffi::mode::destroy_property_blob(fd.as_fd(), blob);
    }
}

/// 3D LUT → 供 GL 上传的 RGBA8 数据（alpha 固定 255）。
pub fn lut3d_rgba8(data: &[f32]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() / 3 * 4);
    for rgb in data.as_chunks::<3>().0 {
        out.push(to_u8(rgb[0]));
        out.push(to_u8(rgb[1]));
        out.push(to_u8(rgb[2]));
        out.push(255);
    }
    out
}

fn to_u8(v: f32) -> u8 {
    (v.clamp(0.0, 1.0) * 255.0).round() as u8
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ramp(n: usize) -> Vec<f32> {
        (0..n).map(|i| i as f32 / (n - 1) as f32).collect()
    }

    #[test]
    fn gamma_resample_keeps_endpoints() {
        let gamma = ColorGamma {
            red: ramp(3),
            green: ramp(3),
            blue: ramp(3),
        };
        let bytes = gamma_blob_bytes(&gamma, 5);
        assert_eq!(bytes.len(), 5 * 8);
        let first = u16::from_ne_bytes([bytes[0], bytes[1]]);
        let last = u16::from_ne_bytes([bytes[8 * 4], bytes[8 * 4 + 1]]);
        assert_eq!(first, 0);
        assert_eq!(last, 65535);
    }

    #[test]
    fn gamma_validate_rejects_mismatched_channels() {
        let gamma = ColorGamma {
            red: ramp(4),
            green: ramp(3),
            blue: ramp(4),
        };
        assert!(validate_gamma(&gamma).is_err());
    }

    #[test]
    fn ctm_encodes_s31_32() {
        let mut ctm = [0.0f64; 9];
        ctm[0] = 1.0;
        ctm[4] = 0.5;
        let bytes = ctm_blob_bytes(&ctm);
        assert_eq!(bytes.len(), 72);
        let one = i64::from_ne_bytes(bytes[0..8].try_into().unwrap());
        let half = i64::from_ne_bytes(bytes[32..40].try_into().unwrap());
        assert_eq!(one, 1 << 32);
        assert_eq!(half, 1 << 31);
    }

    #[test]
    fn lut3d_validation_checks_size_and_len() {
        let caps = ScreenColorCaps {
            lut3d: true,
            ..Default::default()
        };
        let color = ScreenColor {
            lut3d: Some(crate::protocol::ColorLut3d {
                size: 2,
                data: vec![0.0; 2 * 2 * 2 * 3],
            }),
            ..Default::default()
        };
        assert!(validate_color(&color, &caps).is_ok());
        let bad = ScreenColor {
            lut3d: Some(crate::protocol::ColorLut3d {
                size: 2,
                data: vec![0.0; 3],
            }),
            ..Default::default()
        };
        assert!(validate_color(&bad, &caps).is_err());
    }

    #[test]
    fn parses_set_screen_color_wire_format() {
        let json = r#"{
            "type": "SetScreenColor",
            "screen_index": 0,
            "color": {
                "gamma": { "red": [0.0, 1.0], "green": [0.0, 1.0], "blue": [0.0, 0.5] },
                "ctm": [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0],
                "lut3d": { "size": 2, "data": [
                    0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 1.0, 1.0, 0.0,
                    0.0, 0.0, 1.0, 1.0, 0.0, 1.0, 0.0, 1.0, 1.0, 1.0, 1.0, 1.0
                ] }
            }
        }"#;
        let message: crate::protocol::ClientMessage = serde_json::from_str(json).unwrap();
        let crate::protocol::ClientMessage::SetScreenColor {
            screen_index,
            color,
        } = message
        else {
            panic!("应解析为 SetScreenColor");
        };
        assert_eq!(screen_index, 0);
        assert!(color.gamma.is_some());
        assert!(color.ctm.is_some());
        assert_eq!(color.lut3d.as_ref().map(|l| l.size), Some(2));
        let caps = ScreenColorCaps {
            gamma_lut_size: 256,
            ctm: true,
            lut3d: true,
        };
        assert!(validate_color(&color, &caps).is_ok());
    }

    #[test]
    fn validate_rejects_missing_hardware() {
        let caps = ScreenColorCaps::default();
        let color = ScreenColor {
            ctm: Some([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0]),
            ..Default::default()
        };
        assert!(validate_color(&color, &caps).is_err());
    }
}

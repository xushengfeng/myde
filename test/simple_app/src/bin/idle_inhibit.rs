//! idle-inhibit-unstable-v1 测试客户端：映射一个 surface，创建 inhibitor，停留一段时间后销毁。
//! 环境变量：
//! - `IDLE_INHIBIT_HOLD_MS`：创建 inhibitor 后保持的毫秒数（默认 3000）
//! - `IDLE_INHIBIT_AFTER_RELEASE_MS`：销毁后继续存活的时间（默认 3000）

use std::os::fd::AsFd;
use std::thread;
use std::time::Duration;

use anyhow::Result;
use simple_app::dmabuf;
use wayland_client::protocol::{wl_buffer, wl_compositor, wl_registry, wl_shm, wl_shm_pool, wl_surface};
use wayland_client::{Connection, Dispatch, QueueHandle};
use wayland_protocols::wp::idle_inhibit::zv1::client::{
    zwp_idle_inhibit_manager_v1, zwp_idle_inhibitor_v1,
};

struct App {
    compositor: Option<wl_compositor::WlCompositor>,
    shm: Option<wl_shm::WlShm>,
    manager: Option<zwp_idle_inhibit_manager_v1::ZwpIdleInhibitManagerV1>,
}

impl Dispatch<wl_registry::WlRegistry, ()> for App {
    fn event(
        state: &mut Self,
        registry: &wl_registry::WlRegistry,
        event: wl_registry::Event,
        _: &(),
        _: &Connection,
        qh: &QueueHandle<Self>,
    ) {
        if let wl_registry::Event::Global {
            name,
            interface,
            version,
        } = event
        {
            match interface.as_str() {
                "wl_compositor" => state.compositor = Some(registry.bind(name, version.min(4), qh, ())),
                "wl_shm" => state.shm = Some(registry.bind(name, version.min(1), qh, ())),
                "zwp_idle_inhibit_manager_v1" => {
                    state.manager = Some(registry.bind(name, version.min(1), qh, ()))
                }
                _ => {}
            }
        }
    }
}

macro_rules! impl_ignore_dispatch {
    ($($ty:ty),* $(,)?) => {
        $(
            impl Dispatch<$ty, ()> for App {
                fn event(_: &mut Self, _: &$ty, _: <$ty as wayland_client::Proxy>::Event, _: &(), _: &Connection, _: &QueueHandle<Self>) {}
            }
        )*
    };
}

impl_ignore_dispatch!(
    wl_compositor::WlCompositor,
    wl_surface::WlSurface,
    wl_shm::WlShm,
    wl_shm_pool::WlShmPool,
    wl_buffer::WlBuffer,
    zwp_idle_inhibit_manager_v1::ZwpIdleInhibitManagerV1,
    zwp_idle_inhibitor_v1::ZwpIdleInhibitorV1,
);

fn env_ms(name: &str, default: u64) -> u64 {
    std::env::var(name)
        .ok()
        .and_then(|value| value.parse().ok())
        .unwrap_or(default)
}

fn main() -> Result<()> {
    let conn = Connection::connect_to_env()?;
    let mut event_queue = conn.new_event_queue::<App>();
    let qh = event_queue.handle();
    let _registry = conn.display().get_registry(&qh, ());

    let mut app = App {
        compositor: None,
        shm: None,
        manager: None,
    };
    event_queue.roundtrip(&mut app)?;

    let compositor = app.compositor.clone().expect("wl_compositor not available");
    let shm = app.shm.clone().expect("wl_shm not available");
    let manager = app.manager.clone().expect("zwp_idle_inhibit_manager_v1 not available");

    let width = 64;
    let height = 64;
    let stride = width * 4;
    let fd = dmabuf::create_memfd_with_pixels(width, height, stride, |_x, _y| [0, 0, 0, 255])?;
    let pool = shm.create_pool(fd.as_fd(), stride as i32 * height, &qh, ());
    let buffer = pool.create_buffer(0, width, height, stride, wl_shm::Format::Argb8888, &qh, ());
    pool.destroy();

    let surface = compositor.create_surface(&qh, ());
    surface.attach(Some(&buffer), 0, 0);
    surface.damage(0, 0, width, height);
    surface.commit();
    event_queue.roundtrip(&mut app)?;

    let inhibitor = manager.create_inhibitor(&surface, &qh, ());
    event_queue.roundtrip(&mut app)?;
    println!("inhibited");
    thread::sleep(Duration::from_millis(env_ms("IDLE_INHIBIT_HOLD_MS", 3000)));

    inhibitor.destroy();
    event_queue.roundtrip(&mut app)?;
    println!("released");
    thread::sleep(Duration::from_millis(env_ms("IDLE_INHIBIT_AFTER_RELEASE_MS", 3000)));
    Ok(())
}

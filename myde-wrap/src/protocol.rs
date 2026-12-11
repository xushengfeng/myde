use serde::{Deserialize, Serialize};

/// 矩形区域定义
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Rect {
    /// 左上角 x 坐标（相对于窗口左上角）
    pub x: i32,
    /// 左上角 y 坐标（相对于窗口左上角）
    pub y: i32,
    /// 矩形宽度
    pub width: u32,
    /// 矩形高度
    pub height: u32,
}

/// 变换参数定义
///
/// 旋转作用于**截取**阶段：截取区域以 (rect.x, rect.y) 为锚点、绕锚点旋转 rotation 度，
/// 长宽为 rect.width × rect.height；截取结果转正后拉伸填充到目标屏幕
///（隐式缩放：scale = 屏幕尺寸 / 截取长宽），并保持直角。
///
/// 等价于：把画布绕 (rect.x, rect.y) 旋转 -rotation 度后，
/// 截取以锚点为左上角的 rect.width × rect.height 区域，拉伸铺满目标屏幕。
///
/// 示例（rect = {x: 0, y: 0, width: 800, height: 600}）：
///   - rotation=0: 截取 (0, 0, 800, 600)，拉伸铺满屏幕
///   - rotation=15: 区域绕 (0, 0) 偏转 15° 截取（显示内容逆时针偏转），转正后拉伸铺满屏幕
///   - rotation=90: 截取竖条区域，转正后拉伸铺满屏幕
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Transform {
    /// 截取区域相对画布的旋转角度（度）
    pub rotation: f64,
}

impl Default for Transform {
    fn default() -> Self {
        Self { rotation: 0.0 }
    }
}

/// 屏幕模式（分辨率 + 刷新率）
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ModeInfo {
    /// 模式宽度（像素）
    pub width: u32,
    /// 模式高度（像素）
    pub height: u32,
    /// 刷新率（Hz）
    pub refresh_rate: u32,
}

/// 每通道 gamma LUT（VCGT 等价物）。三个数组长度相同，取值 0..1。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColorGamma {
    pub red: Vec<f32>,
    pub green: Vec<f32>,
    pub blue: Vec<f32>,
}

/// 3D LUT：`size` × `size` × `size` 个 RGB 采样点，`data` 长度为 size³×3，
/// 通道顺序 RGB，r 下标变化最快，取值 0..1。
///
/// DRM 没有标准的 CRTC/平面 3D LUT 属性，wrap 在渲染器里做
/// （内容合成后、硬件 CTM/gamma 之前），需要走离屏渲染路径。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColorLut3d {
    pub size: u32,
    pub data: Vec<f32>,
}

/// 单个屏幕的颜色处理链：3D LUT → 3×3 CTM → gamma LUT。
/// 字段为 `None` 表示复位该阶段。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScreenColor {
    /// 每通道 1D LUT，硬件 `GAMMA_LUT`
    #[serde(default)]
    pub gamma: Option<ColorGamma>,
    /// 3×3 颜色矩阵，行主序，硬件 `CTM`（s31.32）
    #[serde(default)]
    pub ctm: Option<[f64; 9]>,
    /// 3D LUT，由渲染器实现
    #[serde(default)]
    pub lut3d: Option<ColorLut3d>,
}

/// 屏幕颜色能力。旧版 wrap 没有该字段。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ScreenColorCaps {
    /// 硬件 gamma LUT 条目数；0 表示不支持
    #[serde(default)]
    pub gamma_lut_size: u32,
    /// 是否支持硬件 3×3 CTM
    #[serde(default)]
    pub ctm: bool,
    /// 是否支持 3D LUT（渲染器实现，启用后强制离屏合成）
    #[serde(default)]
    pub lut3d: bool,
}

/// 屏幕信息
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScreenInfo {
    /// 屏幕名称（如 "Screen-0"、"eDP-1"、"HDMI-1"）
    pub name: String,
    /// 当前屏幕宽度（像素）
    pub width: u32,
    /// 当前屏幕高度（像素）
    pub height: u32,
    /// 当前刷新率（Hz）
    pub refresh_rate: u32,
    /// 该屏幕支持的全部模式；后端不提供时为当前模式
    #[serde(default)]
    pub modes: Vec<ModeInfo>,
    /// 颜色处理能力
    #[serde(default)]
    pub color: ScreenColorCaps,
    /// DRM connector id（和 ddcutil 的 `drm_connector_id` 对应），用于把
    /// 物理屏和 DDC 显示器合并成同一个颜色设备；旧版 wrap 为 0。
    #[serde(default)]
    pub connector_id: u32,
    /// sysfs connector 名（如 `card0-eDP-1`），和 ddcutil 的 DRM connector
    /// 对应，比 id 更适合做持久化标识；旧版 wrap 没有。
    #[serde(default)]
    pub connector_name: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ClientMessage {
    /// 控制连接的首帧认证。token 由 wrap 通过继承的文件描述符交给桌面，
    /// 认证通过前连接不能收发其他消息。
    Auth {
        token: String,
    },
    SetWindowSize {
        width: u32,
        height: u32,
    },
    CaptureRects {
        rects: Vec<Rect>,
    },
    TransformRects {
        transforms: Vec<Transform>,
    },
    /// 将画布截取区域渲染到屏幕（一个屏幕一个截取区域）
    ///
    /// - `rect` 为截取区域（内容坐标），以 (x, y) 为锚点旋转 `transform.rotation`
    ///   度截取，转正后拉伸填充到 `screen_index` 屏幕
    /// - `rect` 缺省（null 或不传）表示应用内容范围（拉伸铺满）
    /// - `transform` 缺省（null 或不传）表示不旋转
    RenderToScreen {
        screen_index: usize,
        #[serde(default)]
        rect: Option<Rect>,
        #[serde(default)]
        transform: Option<Transform>,
    },
    GetScreens,
    /// 切换屏幕模式（分辨率 + 刷新率）
    ///
    /// 只接受 `GetScreens` 返回的 `modes` 中存在的模式。DRM 后端立即切换，
    /// winit 后端的窗口尺寸由宿主决定，不支持切换。
    SetScreenMode {
        screen_index: usize,
        width: u32,
        height: u32,
        refresh_rate: u32,
    },
    SetInputEnabled {
        enabled: bool,
    },
    /// 设置屏幕电源（DPMS）。`screen_index` 缺省或为 null 表示所有屏幕。
    /// 只在 DRM 后端生效，winit 后端忽略。
    SetScreenPower {
        on: bool,
        #[serde(default)]
        screen_index: Option<usize>,
    },
    /// 设置单个屏幕的颜色处理链（3D LUT → CTM → gamma LUT）。
    ///
    /// `color` 中未提供的阶段（null / 缺省）会被复位。DRM 后端要求对应硬件
    /// 属性存在（见 `GetScreens` 返回的 `color`）；winit 后端返回 `Error`。
    SetScreenColor {
        screen_index: usize,
        #[serde(default)]
        color: ScreenColor,
    },
    /// 回应 wrap 的 Ping：证明页面事件循环仍在运行
    Pong,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type")]
pub enum ServerResponse {
    WindowSizeSet {
        width: u32,
        height: u32,
    },
    RectsCaptured {
        rects: Vec<Rect>,
    },
    RectsTransformed,
    RenderedToScreen {
        screen_index: usize,
    },
    Screens {
        screens: Vec<ScreenInfo>,
    },
    /// 屏幕已切换到新模式（字段为实际生效的模式）
    ScreenMode {
        screen_index: usize,
        width: u32,
        height: u32,
        refresh_rate: u32,
    },
    InputState {
        enabled: bool,
    },
    /// `screens` 为实际被接受的屏幕下标；winit 后端返回空数组
    ScreenPower {
        on: bool,
        screens: Vec<usize>,
    },
    /// 颜色处理链已下发（硬件属性立即生效，3D LUT 在下一帧渲染时生效）
    ScreenColorSet {
        screen_index: usize,
    },
    /// 页面存活检测：客户端收到后应立即回 Pong
    Ping,
    Error {
        message: String,
    },
}

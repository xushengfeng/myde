# MyDE portal 配置

这两个文件用于让系统的 `xdg-desktop-portal` 选择 MyDE 后端：

- `portals/myde.portal` → `/usr/share/xdg-desktop-portal/portals/myde.portal`
- `myde-portals.conf` → `/usr/share/xdg-desktop-portal/myde-portals.conf`

MyDE 声明 `FileChooser`、`Screenshot`、`ScreenCast`、`RemoteDesktop`、`Access` 和 `Inhibit` 六个接口。

会话需要设置 `XDG_CURRENT_DESKTOP=MyDE`。开发和测试时可以用
`XDG_DESKTOP_PORTAL_DIR` 指向 `assets/portal/portals`，不要改系统文件。

MyDE 默认启动私有 dbus + xdg-desktop-portal，把 MyDE 启动的应用连到内部 portal；
用 `--no-internal-portal` 或 `MYDE_INTERNAL_PORTAL=0` 关闭。配置文件会写到 MyDE 的
userData 目录，不会写入系统目录。

私有总线先启动，`xdg-desktop-portal` 前端等桌面把 impl 后端注册好后再启动：前端启动时
会读取 `AvailableCursorModes` / `AvailableSourceTypes` 等后端属性，读不到会一直用空值。

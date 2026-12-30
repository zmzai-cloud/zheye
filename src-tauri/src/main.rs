// Prevents an additional console window on Windows in release builds.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // Linux Wayland 会话下，WebKitGTK DMABUF 渲染器容易因驱动或打包库差异触发
    // EGL_BAD_PARAMETER 或协议错误；仅在用户未显式设置时默认关闭以保证兼容性。
    #[cfg(target_os = "linux")]
    if std::env::var_os("WEBKIT_DISABLE_DMABUF_RENDERER").is_none() {
        std::env::set_var("WEBKIT_DISABLE_DMABUF_RENDERER", "1");
    }

    zheye_app_lib::run()
}

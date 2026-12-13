mod attr;
mod bridge;
mod filesystem;
mod mount;

use neon::prelude::*;

#[neon::main]
fn main(mut cx: ModuleContext) -> NeonResult<()> {
    cx.export_function("mount", mount::mount)?;
    cx.export_function("unmount", mount::unmount)?;
    cx.export_function("respondEmpty", mount::respond_empty)?;
    cx.export_function("respondError", mount::respond_error)?;
    cx.export_function("respondAttr", mount::respond_attr)?;
    cx.export_function("respondData", mount::respond_data)?;
    cx.export_function("respondWrite", mount::respond_write)?;
    cx.export_function("respondOpen", mount::respond_open)?;
    cx.export_function("respondCreate", mount::respond_create)?;
    cx.export_function("respondStatfs", mount::respond_statfs)?;
    cx.export_function("respondDir", mount::respond_dir)?;
    cx.export_function("respondOffset", mount::respond_offset)?;
    Ok(())
}

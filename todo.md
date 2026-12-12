# todo

## 互联窗口：自动拉取镜像的出场动画未生效

- 现状：自动拉取的镜像直接出现、没有出场动画（`desktop/official/src/main.ts` 的 `pullRemoteWindow(key, auto)` 尾部起飞段）；功能本身可用（不建待拉取 mask、新屏开出、首帧前显示拉取等待页）。
- 预期：镜像像无来源直建窗口那样从屏幕中心（可用中心 64×64）起飞，落到最终盒。
- 实现现状：用 `startWindowBoxTransition` 在镜像自己的几何轴（`mirrorBoxSource`）上做起飞——起点写 64×64 居中小盒再过渡到最终盒；没有接 `beginTopLevelLaunch`，因为 launch 状态机的飞行槽和 `releaseFrameBox` 收尾（顶层内部窗口按自然尺寸居中重写外框）与镜像自管的外框所有权冲突。
- 排查方向：
  - 确认动画齿轮真的在跑（`mirror.box.gear`）：同 tick 内 `applyLayout` 先写最终盒、随后写起点盒再起动画，检查是否被后续盒写入打断；
  - `BOX_ANIM` 180ms 观感可能太短，或与 `addWindowScreen` 的切屏/渲染动画重叠被掩盖；
  - 若要字面统一 launch 飞行（飞行槽、屏在后面滑、白 mask 渐隐那套），需要重构 launch/frame 的盒归属后才能接 `beginTopLevelLaunch`。

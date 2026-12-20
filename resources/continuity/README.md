# 本地场记检测组件

推理使用 ONNX Runtime Web 的 CPU WebAssembly 实现。输入仅为当前镜头解码后的小尺寸画面，检测器输出人脸位置、五点相对位置或手掌候选框，不保存身份特征。

文件来自 [OpenCV Zoo 固定提交 48b10fa5](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models)，原文件未经修改。各自的许可与权重一同分发。

| 文件 | 许可 | SHA-256 |
| --- | --- | --- |
| [face_detection_yunet_2026may.onnx](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/face_detection_yunet) | MIT，见 face_detection_yunet.LICENSE | ebafce4e3c118d6554634be5c27ab333b4c047a9a8c3faf1d7cf93101c22f0f0 |
| [palm_detection_mediapipe_2023feb.onnx](https://github.com/opencv/opencv_zoo/tree/48b10fa505aeb51fbd127fc60a5c660040e823b7/models/palm_detection_mediapipe) | Apache-2.0，见 palm_detection_mediapipe.LICENSE | 78ff51c38496b7fc8b8ebdb6cc8c1abb02fa6c38427c6848254cdaba57fcce7c |

[ONNX Runtime](https://github.com/microsoft/onnxruntime) 使用 MIT 许可，见 onnxruntime.LICENSE。该目录中的第三方组件遵循各自许可。

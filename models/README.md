# Face models

| File | What it is | Source | License |
|---|---|---|---|
| `yunet.onnx` | YuNet face finder (2023mar) | [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_detection_yunet) | MIT (`LICENSE-yunet`) |
| `sface.onnx` | SFace face recognizer (2021dec) | [OpenCV Zoo](https://github.com/opencv/opencv_zoo/tree/main/models/face_recognition_sface) | Apache 2.0 (`LICENSE-sface`) |
| `*.bin`, `*.json` | face-api.js models (fallback recognizer) | [@vladmandic/face-api](https://github.com/vladmandic/face-api) | MIT (`../vendor/LICENSE-face-api`) |

Changes from the originals (weights are unchanged):

- `yunet.onnx`: the input size is no longer fixed at 640×640, so the greeter can pass any size that is a multiple of 32 (the model's own reshapes already allowed it). This saves about 40% of the work on a 16:9 camera picture.
- `sface.onnx`: the weights were listed as model inputs as well as weights, which made onnxruntime print about 170 warnings. They are now listed only as weights.

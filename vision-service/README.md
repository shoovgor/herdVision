# HerdVision vision service

Runs YOLO-World (detect) + YOLO-seg (outlines) + Depth Anything V2 (near/far order) + YOLO-cls (species check)
+ ByteTrack per camera, and fuses two cameras on a shared ground map so hidden animals are still counted once.

## Colab (GPU runtime)
```python
!git clone <your repo> && cd <repo>/vision-service
!pip install -r requirements.txt
import os; os.environ["NGROK_AUTHTOKEN"] = "<your ngrok token>"
!python service.py
```
Copy the printed `PUBLIC URL` into the app's service address field.

Options (env vars): `CONF`, `MATCH_DIST`, `OCCLUSION_OVERLAP`, `CLS_CHECK_BELOW`, `USE_OBB=1` (drone/top-down only).

## Two cameras
1. Point both cameras at the same patch of ground from different sides. Mount them so they don't move.
2. In the app, pick Camera A and Camera B, then press **Хоёр камерыг тааруулах**. Tap the same 4 ground marks in both pictures, in the same order.
3. Start counting. An animal seen by both cameras counts once. An animal hidden behind another animal in one view still counts once, through the other camera.

"""Run Piper's HTTP server with ONNX Runtime tuned for a small container.

Piper offers no options for these. Measured on an M1 with a 4-CPU limit:
the memory arena grew past 1 GB, and the default 8 threads fought over 4 CPUs.
"""
import os
import runpy

import onnxruntime

_InferenceSession = onnxruntime.InferenceSession


def tuned_session(model, sess_options=None, **kwargs):
    options = sess_options or onnxruntime.SessionOptions()
    options.enable_cpu_mem_arena = False
    options.enable_mem_pattern = False
    options.intra_op_num_threads = int(os.environ.get("TTS_THREADS", "4"))
    return _InferenceSession(model, sess_options=options, **kwargs)


onnxruntime.InferenceSession = tuned_session
runpy.run_module("piper_tts.http_server", run_name="__main__", alter_sys=True)

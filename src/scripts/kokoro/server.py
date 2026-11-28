#!/usr/bin/env python3
"""Local-only Kokoro speech. No telemetry, external requests, or text/audio files."""
import argparse
import io
import json
import math
from pathlib import Path
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import wave

SERVICE = 'marginalia-kokoro-v1'
ORIGINS = {'tauri://localhost', 'http://tauri.localhost', 'https://tauri.localhost', 'http://localhost:3000'}
MODEL = 'kokoro-v1.0'
NAMES = 'af_alloy af_aoede af_bella af_heart af_jessica af_kore af_nicole af_nova af_river af_sarah af_sky am_adam am_echo am_eric am_fenrir am_liam am_michael am_onyx am_puck am_santa bf_alice bf_emma bf_isabella bf_lily bm_daniel bm_fable bm_george bm_lewis ef_dora em_alex ff_siwis hf_alpha hf_beta hm_omega hm_psi if_sara im_nicola jf_alpha jf_gongitsune jf_nezumi jf_tebukuro jm_kumo pf_dora pm_alex pm_santa zf_xiaobei zf_xiaoni zf_xiaoxiao zf_xiaoyi zm_yunjian zm_yunxi zm_yunxia zm_yunyang em_santa'.split()
VOICES = {name: index for index, name in enumerate(NAMES) if name[0] in 'abz'}


def voice_list():
    return [{'id': name, 'name': ('Voice ' + name[3:]) if name[3:].isdigit() else name[3:].title(),
             'language': 'zh-CN' if name[0] == 'z' else 'en-GB' if name[0] == 'b' else 'en-US',
             'gender': 'female' if name[1] == 'f' else 'male'} for name in VOICES]


def validate_request(data):
    if not isinstance(data, dict):
        raise ValueError('Expected a JSON object.')
    text = data.get('input')
    if not isinstance(text, str) or not text.strip() or len(text) > 2000:
        raise ValueError('Speech input must contain 1–2000 characters.')
    voice = data.get('voice', 'af_heart')
    if not isinstance(voice, str) or voice not in VOICES:
        raise ValueError('Choose an available English or Mandarin voice.')
    speed = data.get('speed', 1)
    if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not math.isfinite(speed) or not 0.5 <= speed <= 2:
        raise ValueError('Speed must be between 0.5 and 2.')
    if data.get('response_format', 'wav') != 'wav':
        raise ValueError('Only WAV output is supported.')
    return text, VOICES[voice], float(speed)


def load_model(directory):
    import sherpa_onnx
    root = Path(directory)
    kokoro = sherpa_onnx.OfflineTtsKokoroModelConfig(
        model=str(root / 'model.onnx'), voices=str(root / 'voices.bin'), tokens=str(root / 'tokens.txt'),
        data_dir=str(root / 'espeak-ng-data'),
        lexicon=','.join(str(root / name) for name in ['lexicon-us-en.txt', 'lexicon-zh.txt']))
    config = sherpa_onnx.OfflineTtsConfig(
        model=sherpa_onnx.OfflineTtsModelConfig(kokoro=kokoro, num_threads=2, debug=False, provider='cpu'),
        rule_fsts=','.join(str(root / name) for name in ['date-zh.fst', 'number-zh.fst', 'phone-zh.fst']),
        max_num_sentences=1)
    if not config.validate():
        raise RuntimeError('Kokoro model files are missing or incomplete. Run setup-kokoro.sh again.')
    return sherpa_onnx.OfflineTts(config)


def make_handler(model):
    lock = threading.Lock()

    class Handler(BaseHTTPRequestHandler):
        def log_message(self, *_):
            pass  # Never log book text or request paths.

        def allowed(self):
            return self.headers.get('Origin') in ORIGINS or not self.headers.get('Origin')

        def reply(self, status, body, content_type='application/json'):
            if isinstance(body, dict):
                body = json.dumps(body, ensure_ascii=False).encode()
            self.send_response(status)
            origin = self.headers.get('Origin')
            if origin in ORIGINS:
                self.send_header('Access-Control-Allow-Origin', origin)
                self.send_header('Vary', 'Origin')
            self.send_header('Content-Type', content_type)
            self.send_header('Content-Length', str(len(body)))
            self.send_header('Cache-Control', 'no-store')
            self.end_headers()
            try:
                self.wfile.write(body)
            except (BrokenPipeError, ConnectionResetError):
                pass  # Stop/skip closes the request on purpose.

        def do_OPTIONS(self):
            if not self.allowed():
                return self.reply(403, {'error': 'Origin not allowed.'})
            self.send_response(204)
            self.send_header('Access-Control-Allow-Origin', self.headers.get('Origin', 'tauri://localhost'))
            self.send_header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS')
            self.send_header('Access-Control-Allow-Headers', 'Content-Type')
            self.end_headers()

        def do_GET(self):
            if not self.allowed():
                return self.reply(403, {'error': 'Origin not allowed.'})
            if self.path == '/health':
                return self.reply(200, {'service': SERVICE, 'ready': True, 'model': MODEL})
            if self.path == '/v1/audio/voices':
                return self.reply(200, {'voices': voice_list()})
            self.reply(404, {'error': 'Unknown endpoint.'})

        def do_POST(self):
            if not self.allowed():
                return self.reply(403, {'error': 'Origin not allowed.'})
            if self.path != '/v1/audio/speech':
                return self.reply(404, {'error': 'Unknown endpoint.'})
            try:
                length = int(self.headers.get('Content-Length', '0'))
                if length <= 0 or length > 16000:
                    raise ValueError('Invalid request size.')
                if self.headers.get_content_type() != 'application/json':
                    raise ValueError('Send application/json.')
                text, sid, speed = validate_request(json.loads(self.rfile.read(length)))
            except (ValueError, UnicodeDecodeError) as error:
                return self.reply(400, {'error': str(error)})
            if not lock.acquire(timeout=5):
                return self.reply(429, {'error': 'Kokoro is busy. Try again in a moment.'})
            try:
                import numpy as np
                audio = model.generate(text, sid=sid, speed=speed)
                if not len(audio.samples) or not np.isfinite(audio.samples).all():
                    raise RuntimeError('No speech was generated.')
                samples = (np.clip(audio.samples, -1, 1) * 32767).astype('<i2').tobytes()
                output = io.BytesIO()
                with wave.open(output, 'wb') as wav:
                    wav.setnchannels(1)
                    wav.setsampwidth(2)
                    wav.setframerate(audio.sample_rate)
                    wav.writeframes(samples)
                self.reply(200, output.getvalue(), 'audio/wav')
            except Exception:
                self.reply(500, {'error': 'Kokoro could not generate this passage. Try another voice.'})
            finally:
                lock.release()
    return Handler


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--model', required=True)
    parser.add_argument('--port', type=int, default=8880)
    args = parser.parse_args()
    model = load_model(args.model)
    server = ThreadingHTTPServer(('127.0.0.1', args.port), make_handler(model))
    server.daemon_threads = True
    print(f'Kokoro ready at http://127.0.0.1:{args.port}', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()


if __name__ == '__main__':
    main()

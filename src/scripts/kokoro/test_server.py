import json
import threading
import unittest
import urllib.request
import urllib.error
import wave
import io
from http.server import ThreadingHTTPServer
from types import SimpleNamespace
from server import make_handler, validate_request, voice_list


class ServerTests(unittest.TestCase):
    def test_validation_and_voices(self):
        self.assertEqual(validate_request({'input': '你好', 'voice': 'zf_xiaoxiao', 'speed': 1.25}), ('你好', 47, 1.25))
        self.assertEqual(validate_request({'input': 'Hello', 'voice': 'af_heart'})[1], 3)
        self.assertEqual(len(voice_list()), 36)
        self.assertEqual(sum(v['language'] == 'zh-CN' for v in voice_list()), 8)
        self.assertEqual(validate_request({'input': '测试', 'voice': 'zm_yunxi'})[1], 50)
        self.assertEqual(validate_request({'input': 'Hello', 'voice': 'bf_emma'})[1], 21)
        for bad in [[], {}, {'input': ''}, {'input': 'a' * 2001}, {'input': 'x', 'voice': '../secret'}, {'input': 'x', 'voice': 'af_maple'},
                    {'input': 'x', 'speed': True}, {'input': 'x', 'speed': float('nan')}, {'input': 'x', 'speed': 10}]:
            with self.assertRaises(ValueError): validate_request(bad)

    def test_http_contract_and_origin_check(self):
        model = SimpleNamespace(generate=lambda *a, **kw: SimpleNamespace(samples=[0, .1, -.1] * 100, sample_rate=24000))
        server = ThreadingHTTPServer(('127.0.0.1', 0), make_handler(model))
        thread = threading.Thread(target=server.serve_forever, daemon=True); thread.start()
        url = f'http://127.0.0.1:{server.server_port}'
        try:
            with urllib.request.urlopen(url + '/health') as response:
                health = json.load(response)
                self.assertTrue(health['ready'])
                self.assertEqual(health['model'], 'kokoro-v1.0')
            data = json.dumps({'input': 'Hello 世界。', 'voice': 'af_heart'}).encode()
            request = urllib.request.Request(url + '/v1/audio/speech', data=data, headers={'Content-Type': 'application/json', 'Origin': 'tauri://localhost'})
            with urllib.request.urlopen(request) as response:
                self.assertEqual(response.headers['Access-Control-Allow-Origin'], 'tauri://localhost')
                with wave.open(io.BytesIO(response.read())) as audio:
                    self.assertEqual(audio.getframerate(), 24000); self.assertEqual(audio.getnframes(), 300)
            request.add_header('Origin', 'https://unrelated.example')
            with self.assertRaises(urllib.error.HTTPError) as error: urllib.request.urlopen(request)
            self.assertEqual(error.exception.code, 403)
        finally:
            server.shutdown(); server.server_close(); thread.join()


if __name__ == '__main__': unittest.main()

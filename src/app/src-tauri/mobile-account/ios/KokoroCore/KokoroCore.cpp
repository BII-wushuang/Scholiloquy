#include "include/KokoroCore.h"
#include "SherpaCAPI.h"
#include <string>
#include <cstdlib>
#include <cmath>

extern "C" void *MarginaliaKokoroCreate(const char *directory) {
  try {
    const std::string root(directory);
    const auto model = root + "/model.onnx", voices = root + "/voices.bin";
    const auto tokens = root + "/tokens.txt", espeak = root + "/espeak-ng-data";
    const auto lexicon = root + "/lexicon-us-en.txt," + root + "/lexicon-zh.txt";
    SherpaOnnxOfflineTtsConfig config{};
    config.model.kokoro.model = model.c_str();
    config.model.kokoro.voices = voices.c_str();
    config.model.kokoro.tokens = tokens.c_str();
    config.model.kokoro.data_dir = espeak.c_str();
    config.model.kokoro.lexicon = lexicon.c_str();
    config.model.kokoro.length_scale = 1;
    config.model.num_threads = 2;
    config.model.provider = "cpu";
    // Use the bilingual pronunciation engine directly; the optional FST
    // normalizers in this model pack can erase text on the iOS runtime.
    config.max_num_sentences = 1;
    config.silence_scale = 0.2f;
    return const_cast<SherpaOnnxOfflineTts *>(SherpaOnnxCreateOfflineTts(&config));
  } catch (...) { return nullptr; }
}
extern "C" void MarginaliaKokoroDestroy(void *engine) {
  if (engine) SherpaOnnxDestroyOfflineTts(static_cast<SherpaOnnxOfflineTts *>(engine));
}
extern "C" uint8_t *MarginaliaKokoroGenerate(void *engine, const char *text, int32_t speaker, float speed, int64_t *length) {
  *length = 0;
  if (!engine || !text || !std::isfinite(speed) || speed < .5f || speed > 2.f) return nullptr;
  try {
    const auto audio = SherpaOnnxOfflineTtsGenerate(static_cast<SherpaOnnxOfflineTts *>(engine), text, speaker, speed);
    if (!audio) return nullptr;
    if (audio->n <= 0 || !audio->samples) { SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio); return nullptr; }
    // Reject invalid inference output before converting it to audible PCM.
    for (int32_t i = 0; i < audio->n; ++i) {
      if (!std::isfinite(audio->samples[i])) {
        SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio);
        return nullptr;
      }
    }
    const int64_t size = SherpaOnnxWaveFileSize(audio->n);
    auto buffer = static_cast<uint8_t *>(std::malloc(size));
    if (buffer) {
      SherpaOnnxWriteWaveToBuffer(audio->samples, audio->n, audio->sample_rate, reinterpret_cast<char *>(buffer));
      *length = size;
    }
    SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio);
    return buffer;
  } catch (...) { return nullptr; }
}
extern "C" void MarginaliaKokoroFree(uint8_t *data) { std::free(data); }

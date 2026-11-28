#pragma once
#include <stdint.h>
#ifdef __cplusplus
extern "C" {
#endif
void *MarginaliaKokoroCreate(const char *directory);
void MarginaliaKokoroDestroy(void *engine);
// Caller owns the WAV buffer and must free it with MarginaliaKokoroFree.
uint8_t *MarginaliaKokoroGenerate(void *engine, const char *text, int32_t speaker, float speed, int64_t *length);
void MarginaliaKokoroFree(uint8_t *data);
#ifdef __cplusplus
}
#endif

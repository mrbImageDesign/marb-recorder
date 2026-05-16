# MRB Recorder

App de escritorio web para grabar audio desde el micrófono, exportar a MP3 y transcribir con Gemini.

Hermana de `marb-voice` (TTS) — ésta es la dirección opuesta: STT + grabación.

## Instalación

```bash
npm install
cp .env.example .env
# Edita .env y pon tu GEMINI_API_KEY
```

Tu key de Gemini la sacas en https://aistudio.google.com/apikey

## Uso

```bash
npm run dev
```

O doble clic en `iniciar.bat` (Windows). Abre http://localhost:3000.

### Flujo

1. **Grabar** — pulsa el botón rojo, habla, pulsa stop.
   - O alternativamente: **Subir archivo** — selecciona un audio existente (MP3, WAV, M4A, AAC, OGG, OPUS, FLAC, WEBM, MP4, MOV, AMR, AIFF, WMA, 3GP).
2. **Reproducir** — escucha lo que grabaste o subiste.
3. **Exportar MP3** — descarga el archivo `.mp3`.
4. **Transcribir** — manda el audio a Gemini y devuelve el texto. Puedes copiarlo o descargarlo como `.txt`.

### Notas técnicas

- La grabación nativa del navegador es WebM/Opus. La conversión a MP3 se hace en el cliente con `@breezystack/lamejs` (encoder JS puro).
- La transcripción usa `gemini-2.5-flash` con audio multimodal vía `@google/genai`.
- Backend mínimo (`server.ts`) sirve el frontend de Vite y expone `/transcribe`.

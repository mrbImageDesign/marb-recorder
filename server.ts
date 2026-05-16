import express from 'express';
import { createServer as createViteServer } from 'vite';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';

dotenv.config();

const PORT = Number(process.env.PORT) || 3000;
const apiKey = process.env.GEMINI_API_KEY;

if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
  console.warn('[marb-recorder] AVISO: GEMINI_API_KEY no configurada. La transcripción fallará hasta que la pongas en .env');
}

const ai = new GoogleGenAI({ apiKey: apiKey || '' });

const app = express();
app.use(express.json({ limit: '500mb' }));

app.post('/transcribe', async (req, res) => {
  try {
    const { audio, mimeType } = req.body as { audio?: string; mimeType?: string };
    if (!audio) {
      return res.status(400).json({ error: 'Falta el audio en base64.' });
    }
    if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
      return res.status(500).json({ error: 'GEMINI_API_KEY no configurada en .env' });
    }

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: [
        {
          role: 'user',
          parts: [
            {
              text:
                'Transcribe el siguiente audio en español. Devuelve únicamente la transcripción exacta de lo que se dice, con puntuación natural. No añadas comentarios, encabezados, ni explicaciones. Si el audio está en otro idioma, transcríbelo en su idioma original.',
            },
            {
              inlineData: {
                mimeType: mimeType || 'audio/mp3',
                data: audio,
              },
            },
          ],
        },
      ],
    });

    res.json({ text: response.text || '' });
  } catch (err: any) {
    console.error('[transcribe]', err);
    res.status(500).json({ error: err?.message || 'Error desconocido en la transcripción.' });
  }
});

const vite = await createViteServer({
  server: { middlewareMode: true },
  appType: 'spa',
});
app.use(vite.middlewares);

app.listen(PORT, () => {
  console.log(`\n  MRB Recorder → http://localhost:${PORT}\n`);
});

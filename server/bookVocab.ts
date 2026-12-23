import crypto from 'node:crypto';
import express from 'express';
import { db } from './db.ts';
import { type AuthedRequest, rateLimit, requireAuth, verifyCookieCsrf } from './auth.ts';
import {
  callGroqChatCompletion,
  getCandidateModels,
  isMikoGroqConfigured,
  markGroqRateLimited,
  parseJsonObject,
} from './mikoClient.ts';

export function createBookVocabRouter() {
  const router = express.Router();

  router.get('/books/vocabulary', requireAuth, (req: AuthedRequest, res) => {
    const bookHash = String(req.query.bookHash || '').trim();
    const rows = bookHash
      ? db
          .prepare(
            `SELECT id, book_hash, book_title, word, language, definition, translation, example, source_sentence, created_at
             FROM book_vocabulary
             WHERE user_id = ? AND book_hash = ?
             ORDER BY created_at DESC
             LIMIT 500`
          )
          .all(req.userId!, bookHash)
      : db
          .prepare(
            `SELECT id, book_hash, book_title, word, language, definition, translation, example, source_sentence, created_at
             FROM book_vocabulary
             WHERE user_id = ?
             ORDER BY created_at DESC
             LIMIT 500`
          )
          .all(req.userId!);
    res.json({ words: rows });
  });

  router.post(
    '/books/vocabulary',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('book_vocab_save', 120, 60_000),
    (req: AuthedRequest, res) => {
      const b = (req.body || {}) as Record<string, unknown>;
      const word = String(b.word || '').trim().slice(0, 80);
      const bookHash = String(b.bookHash || '').trim().slice(0, 128);
      if (!word || !bookHash) {
        res.status(400).json({ error: 'Word and bookHash are required.' });
        return;
      }
      const id = crypto.randomUUID();
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO book_vocabulary (
          id, user_id, book_hash, book_title, word, language, definition, translation, example, source_sentence, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(user_id, book_hash, word) DO UPDATE SET
          definition = excluded.definition,
          translation = excluded.translation,
          example = excluded.example,
          source_sentence = excluded.source_sentence`
      ).run(
        id,
        req.userId!,
        bookHash,
        String(b.bookTitle || '').trim().slice(0, 200),
        word,
        String(b.language || 'en').trim().slice(0, 16),
        String(b.definition || '').trim().slice(0, 600),
        String(b.translation || '').trim().slice(0, 200),
        String(b.example || '').trim().slice(0, 400),
        String(b.sourceSentence || '').trim().slice(0, 600),
        now
      );
      const saved = db
        .prepare(
          `SELECT id, book_hash, book_title, word, language, definition, translation, example, source_sentence, created_at
           FROM book_vocabulary WHERE user_id = ? AND book_hash = ? AND word = ?`
        )
        .get(req.userId!, bookHash, word);
      res.json({ word: saved });
    }
  );

  router.delete(
    '/books/vocabulary/:id',
    requireAuth,
    verifyCookieCsrf,
    (req: AuthedRequest, res) => {
      const id = String(req.params.id || '').trim();
      db.prepare('DELETE FROM book_vocabulary WHERE id = ? AND user_id = ?').run(id, req.userId!);
      res.json({ ok: true });
    }
  );

  router.post(
    '/books/define',
    rateLimit('book_define', 45, 60_000),
    async (req, res) => {
      const b = (req.body || {}) as { word?: unknown; language?: unknown; context?: unknown };
      const word = String(b.word || '').trim().slice(0, 80);
      const language = String(b.language || 'en').trim().slice(0, 24);
      const context = String(b.context || '').trim().slice(0, 400);
      if (!word) {
        res.status(400).json({ error: 'Word is required.' });
        return;
      }
      if (!isMikoGroqConfigured()) {
        res.status(503).json({ error: 'Dictionary lookup service is unavailable right now.' });
        return;
      }
      try {
        const candidates = await getCandidateModels('lite');
        const model = candidates[0] || 'llama-3.1-8b-instant';
        const raw = await callGroqChatCompletion({
          model,
          messages: [
            {
              role: 'system',
              content:
                'You are a concise literary dictionary. Return ONLY valid JSON: {"definition":"...","translation":"...","example":"..."}. Give a short clear definition, a helpful translation (Urdu if word is English, English if word is Urdu/other), and one short example sentence.',
            },
            {
              role: 'user',
              content: `Word: "${word}"\nLanguage: ${language}${context ? `\nSentence: "${context}"` : ''}`,
            },
          ],
          temperature: 0.2,
          maxCompletionTokens: 250,
          useJsonMode: true,
          timeoutMs: 6000,
        });
        const parsed = parseJsonObject<{ definition?: unknown; translation?: unknown; example?: unknown }>(raw) || {};
        res.json({
          word,
          definition: String(parsed.definition || '').trim() || `Definition unavailable for "${word}".`,
          translation: String(parsed.translation || '').trim(),
          example: String(parsed.example || '').trim(),
          source: 'ai',
        });
      } catch (err: any) {
        if (err?.status === 429) markGroqRateLimited(err.retryAfterSeconds);
        res.status(err?.status === 429 ? 429 : 502).json({ error: 'Could not look up word right now.' });
      }
    }
  );

  return router;
}

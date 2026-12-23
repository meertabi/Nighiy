import express from 'express';
import {
  callGroqChatCompletion,
  getCandidateModels,
  isGroqRateLimited,
  isMikoGroqConfigured,
  markGroqRateLimited,
  parseJsonObject,
} from './mikoClient.ts';
import { type AuthedRequest, rateLimit, requireAuth, verifyCookieCsrf } from './auth.ts';
import { detectMessageLanguage } from '../shared/languages.ts';

interface RecapMessageInput {
  id: string;
  senderName: string;
  text: string;
  isMention?: boolean;
}

export function createMikoAssistRouter() {
  const router = express.Router();

  // Task 4 — Ephemeral AI thread recap (never posted, never stored beyond request)
  router.post(
    '/ai/recap',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('ai_recap', 12, 60_000),
    async (req: AuthedRequest, res) => {
      if (!isMikoGroqConfigured()) {
        res.status(503).json({ error: 'Miko AI is not configured on this server.' });
        return;
      }
      const body = (req.body || {}) as {
        isSecretChat?: boolean;
        messages?: RecapMessageInput[];
        userName?: string;
      };
      if (body.isSecretChat) {
        res.status(403).json({ error: 'Recap is disabled in secret chats.' });
        return;
      }
      const rawMessages = Array.isArray(body.messages) ? body.messages : [];
      const usable = rawMessages
        .map((m) => ({
          id: String(m?.id || '').trim().slice(0, 100),
          senderName: String(m?.senderName || 'Member').trim().slice(0, 60),
          text: String(m?.text || '').trim().slice(0, 600),
          isMention: Boolean(m?.isMention),
        }))
        .filter((m) => m.id && m.text.length > 0);

      if (usable.length === 0) {
        res.status(400).json({ error: 'No readable messages to summarize.' });
        return;
      }

      // Smart truncation: prioritize mentions + most recent messages up to 200 total, capped by char budget.
      const mentions = usable.filter((m) => m.isMention).slice(-40);
      const recent = usable.slice(-160);
      const seen = new Set<string>();
      const prioritized: RecapMessageInput[] = [];
      for (const m of [...mentions, ...recent]) {
        if (!seen.has(m.id)) {
          seen.add(m.id);
          prioritized.push(m);
        }
      }
      prioritized.sort((a, b) => {
        const ia = usable.findIndex((u) => u.id === a.id);
        const ib = usable.findIndex((u) => u.id === b.id);
        return ia - ib;
      });

      let transcript = '';
      for (const m of prioritized.slice(-200)) {
        const line = `[${m.id}] ${m.senderName}: ${m.text}\n`;
        if (transcript.length + line.length > 14000) break;
        transcript += line;
      }

      const sampleText = prioritized.slice(-20).map((m) => m.text).join(' ');
      const detected = detectMessageLanguage(sampleText);
      const detectedCode = detected?.code || 'en';
      const replyLang =
        detectedCode === 'ur'
          ? 'Urdu (use Urdu script if messages are in Urdu, or Roman Urdu if messages are Roman Urdu)'
          : detected?.name || 'English';

      try {
        const candidates = await getCandidateModels('lite');
        const model = candidates[0] || 'llama-3.1-8b-instant';
        const raw = await callGroqChatCompletion({
          model,
          messages: [
            {
              role: 'system',
              content:
                `You summarize chat threads concisely in ${replyLang}. Return ONLY valid JSON with this exact shape:\n` +
                `{"language":"string","decisions":[{"text":"string","messageId":"string"}],"openQuestions":[{"text":"string","messageId":"string"}],"whoSaidWhat":[{"text":"string","messageId":"string"}]}\n` +
                `Keep max 6 total bullets across all lists. Every messageId MUST match one of the bracketed [id] values in the transcript. Do not invent facts.`,
            },
            {
              role: 'user',
              content: `Transcript:\n${transcript}`,
            },
          ],
          temperature: 0.2,
          maxCompletionTokens: 700,
          useJsonMode: true,
          timeoutMs: isGroqRateLimited() ? 6000 : 9500,
        });

        const parsed =
          parseJsonObject<{
            language?: unknown;
            decisions?: unknown;
            openQuestions?: unknown;
            whoSaidWhat?: unknown;
          }>(raw) || {};
        const validIds = new Set(prioritized.map((m) => m.id));
        const cleanList = (arr: unknown) =>
          (Array.isArray(arr) ? arr : [])
            .map((item) => {
              const obj = (item || {}) as { text?: unknown; messageId?: unknown };
              const text = String(obj.text || '').trim().slice(0, 260);
              const messageId = String(obj.messageId || '').trim();
              if (!text) return null;
              return { text, messageId: validIds.has(messageId) ? messageId : prioritized[prioritized.length - 1].id };
            })
            .filter(Boolean) as Array<{ text: string; messageId: string }>;

        res.json({
          language: String(parsed.language || detectedCode),
          decisions: cleanList(parsed.decisions).slice(0, 4),
          openQuestions: cleanList(parsed.openQuestions).slice(0, 4),
          whoSaidWhat: cleanList(parsed.whoSaidWhat).slice(0, 5),
        });
      } catch (err: any) {
        if (err?.status === 429) markGroqRateLimited(err.retryAfterSeconds);
        res.status(err?.status === 429 ? 429 : 502).json({
          error: 'Could not generate recap right now. Please try again.',
        });
      }
    }
  );

  // Task 10 — Reply coach in the composer (suggestions only, never stored)
  router.post(
    '/ai/coach',
    requireAuth,
    verifyCookieCsrf,
    rateLimit('ai_coach', 30, 60_000),
    async (req: AuthedRequest, res) => {
      if (!isMikoGroqConfigured()) {
        res.status(503).json({ error: 'Miko AI is not configured on this server.' });
        return;
      }
      const body = (req.body || {}) as {
        draft?: string;
        mode?: string;
        targetLanguage?: string;
      };
      const draft = String(body.draft || '').trim().slice(0, 2000);
      const mode = String(body.mode || '').trim().toLowerCase();
      if (!draft) {
        res.status(400).json({ error: 'Draft text is empty.' });
        return;
      }
      if (!['shorter', 'warmer', 'firmer', 'translate'].includes(mode)) {
        res.status(400).json({ error: 'Invalid coach mode.' });
        return;
      }
      const detected = detectMessageLanguage(draft);
      const targetLang = String(body.targetLanguage || (detected?.code === 'ur' ? 'English' : 'Urdu')).slice(0, 40);

      const instruction =
        mode === 'shorter'
          ? 'Rewrite the draft to be noticeably shorter and clearer while keeping the exact meaning and same language/script.'
          : mode === 'warmer'
            ? 'Rewrite the draft to sound warmer, friendlier, and kinder while keeping the exact meaning and same language/script.'
            : mode === 'firmer'
              ? 'Rewrite the draft to sound firmer, clearer, and more confident without being rude, keeping the same language/script.'
              : `Translate the draft naturally into ${targetLang}.`;

      try {
        const candidates = await getCandidateModels('lite');
        const model = candidates[0] || 'llama-3.1-8b-instant';
        const suggestion = await callGroqChatCompletion({
          model,
          messages: [
            {
              role: 'system',
              content:
                `${instruction} Return ONLY the rewritten message text with no quotes, explanations, or preamble.`,
            },
            { role: 'user', content: draft },
          ],
          temperature: 0.3,
          maxCompletionTokens: 450,
          timeoutMs: 4000,
        });
        res.json({
          mode,
          suggestion: suggestion.trim().replace(/^["']|["']$/g, ''),
        });
      } catch (err: any) {
        if (err?.status === 429) markGroqRateLimited(err.retryAfterSeconds);
        res.status(err?.status === 429 ? 429 : 502).json({
          error: 'Could not generate a suggestion right now.',
        });
      }
    }
  );

  return router;
}

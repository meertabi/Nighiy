import { useEffect, useState } from 'react';
import { Check, ChevronRight, Languages, X } from 'lucide-react';
import {
  TRANSLATION_LANGUAGES,
  getLanguageByCode,
} from '../../shared/languages.ts';
import {
  fetchTranslationSettings,
  readCachedTranslationSettings,
  saveTranslationSettings,
  type TranslationSettings,
} from '../lib/translationPrefs.ts';
import { useBackHandler } from '../hooks/useBackHandler.ts';

interface TranslationSettingsSectionProps {
  userId: string;
  onNotice?: (message: string, kind?: 'success' | 'error' | 'info') => void;
}

function ToggleSwitch({
  checked,
  onChange,
  label,
}: {
  checked: boolean;
  onChange: () => void;
  label: string;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onChange}
      className={`relative inline-flex h-[28px] w-[48px] shrink-0 cursor-pointer items-center rounded-full transition-colors focus:outline-none ${
        checked ? 'bg-[#21C063]' : 'bg-slate-300 dark:bg-zinc-700'
      }`}
    >
      <span
        className={`inline-block h-[22px] w-[22px] transform rounded-full bg-white shadow transition-transform ${
          checked ? 'translate-x-[23px]' : 'translate-x-[3px]'
        }`}
      />
    </button>
  );
}

export function TranslationSettingsSection({
  userId,
  onNotice,
}: TranslationSettingsSectionProps) {
  const [settings, setSettings] = useState<TranslationSettings>(() =>
    readCachedTranslationSettings(userId)
  );
  const [picker, setPicker] = useState<'none' | 'target' | 'dnt'>('none');

  useEffect(() => {
    let cancelled = false;
    setSettings(readCachedTranslationSettings(userId));
    void fetchTranslationSettings(userId).then((loaded) => {
      if (!cancelled) setSettings(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [userId]);

  useBackHandler('translation-lang-picker', picker !== 'none', () => {
    setPicker('none');
  });

  const commit = async (next: TranslationSettings) => {
    const prev = settings;
    setSettings(next);
    try {
      await saveTranslationSettings(userId, next);
    } catch {
      setSettings(prev);
      onNotice?.('Could not save translation setting.', 'error');
    }
  };

  const targetLang = getLanguageByCode(settings.targetLanguage);
  const dntSummary =
    settings.doNotTranslate.length === 0
      ? 'None'
      : settings.doNotTranslate.length <= 2
        ? settings.doNotTranslate
            .map((code) => getLanguageByCode(code)?.nativeName || code)
            .join(', ')
        : `${settings.doNotTranslate.length} languages`;

  return (
    <section className="space-y-2" id="settings-language">
      <h2 className="text-xs font-semibold text-slate-500 dark:text-zinc-400 uppercase tracking-wider px-1.5 flex items-center gap-1.5">
        <Languages className="w-3.5 h-3.5 text-[#21C063]" />
        Language &amp; Translation
      </h2>

      <div className="rounded-2xl bg-white dark:bg-[#1C1C1E] border border-black/[0.05] dark:border-white/[0.08] divide-y divide-black/[0.06] dark:divide-white/[0.07] overflow-hidden">
        {/* 1. Show Translate Button */}
        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[15px] font-medium text-slate-900 dark:text-white">
              Show Translate Button
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              Show Translate in message menus for other languages.
            </p>
          </div>
          <ToggleSwitch
            checked={settings.showTranslateButton}
            label="Show Translate Button"
            onChange={() =>
              void commit({
                ...settings,
                showTranslateButton: !settings.showTranslateButton,
              })
            }
          />
        </div>

        {/* 2. Translate Entire Chats */}
        <div className="px-4 py-3.5 flex items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="text-[15px] font-medium text-slate-900 dark:text-white">
              Translate Entire Chats
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              Automatically translate incoming messages unless excluded.
            </p>
          </div>
          <ToggleSwitch
            checked={settings.translateEntireChats}
            label="Translate Entire Chats"
            onChange={() =>
              void commit({
                ...settings,
                translateEntireChats: !settings.translateEntireChats,
              })
            }
          />
        </div>

        {/* 3. Do Not Translate */}
        <button
          type="button"
          onClick={() => setPicker('dnt')}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.04] min-h-[52px]"
        >
          <div className="min-w-0">
            <p className="text-[15px] font-medium text-slate-900 dark:text-white">
              Do Not Translate
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              Languages you already read and understand.
            </p>
          </div>
          <span className="flex items-center gap-1 text-sm text-slate-500 dark:text-zinc-400 shrink-0 max-w-[45%]">
            <span className="truncate">{dntSummary}</span>
            <ChevronRight className="w-4 h-4 shrink-0" />
          </span>
        </button>

        {/* 4. Translation Target */}
        <button
          type="button"
          onClick={() => setPicker('target')}
          className="w-full px-4 py-3.5 flex items-center justify-between gap-3 text-left hover:bg-black/[0.02] dark:hover:bg-white/[0.04] min-h-[52px]"
        >
          <div className="min-w-0">
            <p className="text-[15px] font-medium text-slate-900 dark:text-white">
              Translation Target
            </p>
            <p className="text-xs text-slate-500 dark:text-zinc-400 mt-0.5">
              Language to translate messages into.
            </p>
          </div>
          <span className="flex items-center gap-1 text-sm text-slate-500 dark:text-zinc-400 shrink-0">
            <span>{targetLang ? targetLang.nativeName : 'English'}</span>
            <ChevronRight className="w-4 h-4 shrink-0" />
          </span>
        </button>
      </div>

      {/* Multi-select / Target language modal sheet */}
      {picker !== 'none' && (
        <div
          className="fixed inset-0 z-[120] flex items-end sm:items-center justify-center bg-black/50 backdrop-blur-xs sm:p-4"
          onClick={() => setPicker('none')}
          role="dialog"
          aria-modal="true"
          aria-label={picker === 'dnt' ? 'Do Not Translate' : 'Translation Target'}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full sm:max-w-md max-h-[82dvh] rounded-t-[26px] sm:rounded-[26px] bg-[#F2F2F7] dark:bg-[#1C1C1E] border border-black/[0.08] dark:border-white/[0.12] shadow-2xl flex flex-col overflow-hidden"
          >
            <div className="px-4 py-3.5 border-b border-black/[0.07] dark:border-white/[0.08] flex items-center justify-between gap-2 shrink-0">
              <h3 className="text-[16px] font-display font-semibold text-slate-900 dark:text-white">
                {picker === 'dnt' ? 'Do Not Translate' : 'Translation Target'}
              </h3>
              <button
                type="button"
                onClick={() => setPicker('none')}
                aria-label="Close language picker"
                className="w-8 h-8 rounded-full ios-glass-btn flex items-center justify-center text-slate-700 dark:text-zinc-200"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p2p-scroll divide-y divide-black/[0.06] dark:divide-white/[0.07] bg-white dark:bg-[#161618] pb-[max(0.75rem,env(safe-area-inset-bottom))]">
              {TRANSLATION_LANGUAGES.map((lang) => {
                const selected =
                  picker === 'target'
                    ? settings.targetLanguage === lang.code
                    : settings.doNotTranslate.includes(lang.code);
                return (
                  <button
                    key={lang.code}
                    type="button"
                    onClick={() => {
                      if (picker === 'target') {
                        void commit({ ...settings, targetLanguage: lang.code });
                        setPicker('none');
                      } else {
                        const nextDnt = selected
                          ? settings.doNotTranslate.filter((c) => c !== lang.code)
                          : [...settings.doNotTranslate, lang.code];
                        void commit({ ...settings, doNotTranslate: nextDnt });
                      }
                    }}
                    className="w-full px-4 py-3 flex items-center justify-between gap-3 text-left hover:bg-black/[0.025] dark:hover:bg-white/[0.05] min-h-[48px]"
                  >
                    <div className="min-w-0 flex items-baseline gap-2">
                      <span
                        dir={lang.rtl ? 'rtl' : 'ltr'}
                        className="text-[15px] font-medium text-slate-900 dark:text-white"
                      >
                        {lang.nativeName}
                      </span>
                      {lang.nativeName !== lang.name && (
                        <span className="text-xs text-slate-500 dark:text-zinc-400">
                          {lang.name}
                        </span>
                      )}
                    </div>
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 transition-colors ${
                        selected
                          ? 'bg-[#21C063] text-white'
                          : picker === 'dnt'
                            ? 'border border-slate-300 dark:border-zinc-600'
                            : ''
                      }`}
                    >
                      {selected && <Check className="w-3.5 h-3.5" />}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

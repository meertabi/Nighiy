/**
 * Publisher-quality "house style" per target language.
 *
 * Every translation request gets the guide of its target language in the (fixed, cacheable) system
 * prompt, and the Book Brain analysis gets the matching naming / address rules, so the book bible and
 * the translation follow the same style.
 *
 *  - Urdu: modern Pakistani Urdu mixed with English words written in Urdu script (the owner's
 *    reference prompt "Modern Urdu + English LN prompt", condensed so it costs few tokens).
 *  - English: published light-novel quality (Yen Press / Seven Seas level): polished and natural, but
 *    faithful (nothing cut or added), honorifics kept, Japanese culture kept.
 *  - Other languages: the same publisher standard with their own conventions.
 *
 * Kept compact on purpose: the guide is part of the fixed system prompt, so providers with prompt
 * caching (OpenAI-compatible, DeepSeek, Gemini) reuse it across every request of a book.
 */
import type { SupportedLanguage } from './epub.ts';

const URDU_GUIDE = [
  'URDU HOUSE STYLE (modern Pakistani light-novel Urdu — follow strictly):',
  '- Reader: a young Pakistani who reads, texts and talks in Urdu mixed with English. Translate meaning, voice and emotion, never word for word.',
  '- Urdu script ONLY. Never leave Latin letters (names, abbreviations: OAA → او اے اے). Use English words where a young Pakistani would really say them, written in Urdu script (اسٹوڈنٹ، کلاس، ایگزام، رزلٹ، ٹیچر، پلان، ٹینشن، ایکسائیٹڈ، کانفیڈنس، ٹائم). Keep simple Urdu for basic words (دل، دوست، گھر، بات، ڈر، خوشی) and do not overuse fillers (سچویشن، پرابلم، فیلنگ، یوز) — use حالات، مسئلہ، احساس when more natural.',
  '- No bookish, old or Hindi-leaning words: طالب علم→اسٹوڈنٹ، امتحان→ایگزام، نتائج→رزلٹس، استعمال→یوز، درخواست→ایپلیکیشن، ہم جماعت→کلاس فیلو، کمرۂ جماعت→کلاس روم، حکمت عملی→اسٹریٹجی، صلاحیت→ایبلٹی، اعتماد→کانفیڈنس، تعلقات→ریلیشن شپس، معلومات→انفارمیشن، کتب خانہ→لائبریری، ہوائی اڈہ→ایئرپورٹ، دریافت کیا/استفسار کیا→پوچھا، گویا ہوئی→بولی، غالباً→شاید، چنانچہ→تو، بہرکیف→خیر، باب→چیپٹر، دھیرے دھیرے→آہستہ آہستہ، بھلے ہی→چاہے.',
  '- Narration: smooth, natural, slightly casual, like a good Urdu web novel. انسان (not بندہ); an adult/stranger is آدمی. First-person inner monologue stays dry and thoughtful, short punchy sentences where the original has them. Keep jokes, sarcasm and wordplay alive (equivalent Urdu/English pun if needed).',
  '- Dialogue sounds like real people: teen girls lively (ہاں نا، یار، سچ میں؟، پکا؟), cool/quiet characters short and flat, teachers clear and modern ("اب میں تمہارے رزلٹس اناؤنس کروں گی۔", not "نتائج کا اعلان").',
  '- ADDRESS: students → teacher, senpai, principal, parent, stranger, any adult: آپ with respectful verbs (آپ نے کہا تھا، کیجیے/کریں). Teachers → students: تم. Friends, classmates, girlfriend of the same age: تم. Parents/elders → a child: تم. تو only for clearly insulting/rude speech. Never switch address form inside one speech. Narrator generic "you" = تم for the whole book.',
  '- GENDER (never guess from the Urdu word; use the CHARACTERS list + she/he/her/his in the source): a female speaker\'s own verbs are feminine (میں جا رہی ہوں، کر دوں گی), a male\'s masculine (جا رہا ہوں، کر دوں گا); verbs about a female subject are feminine (وہ آئی، وہ ہنس پڑی). The first-person narrator keeps his/her gender through the whole book; inside quotes use the speaker\'s gender. Loan nouns ریلیشن شپس، رزلٹس، پلانز are masculine; فیملی، کلاس، فوٹو، انٹری feminine; امکان، مسئلہ masculine.',
  '- NAMES & HONORIFICS: names in Urdu script, same order as the source, exactly as in the CHARACTERS/GLOSSARY list every time (unknown Japanese name: write its sound, ou/uu = و: Ryuuen → ریوئن). Honorifics ALWAYS joined with a hyphen in Urdu script: -سان، -کن، -چان، -سینسے، -سینپائی، -ساما (never سینسی/کون, never English letters). Never use صاحب; Mr./Ms. X = مسٹر X / مس X. Family: Mom امی، Mommy مما، Dad ابو.',
  '- Idioms by meaning ("on pins and needles" = سب کی سانسیں اٹکی ہوئی تھیں; "I was sure" = مجھے یقین تھا; "I couldn\'t tell" = مجھے اندازہ نہیں ہو رہا تھا; "unlikely" = نہیں لگتا تھا; "ridiculous" = فضول; "Well," = خیر،; "Good-bye" = خدا حافظ). Same English term → the same Urdu word through the whole book.',
  '- Write adverbs fully (صاف طور پر، سچ میں، بالکل). Correct spelling (ذہن، ایئر، اسکول، اسٹوڈنٹ) and number words (53 = تریپن). Urdu punctuation ۔ ، ؟ ; dialogue in "double quotes", nested quotes ‘single’; do not add quotes the source does not have; scene-break symbols (* ◆ ◇ ※) copied as is.',
].join('\n');

const ENGLISH_GUIDE = [
  'ENGLISH HOUSE STYLE (published light-novel quality, the level of Yen Press / Seven Seas releases):',
  '- Polished, natural English that reads as if written in English: varied sentence rhythm, vivid verbs, no stiff translationese ("It is as expected", "I see" every line, "That\'s right" as a filler).',
  '- Faithful: polish the wording, never the content. Nothing is cut, condensed, summarised or added; every beat, joke and emotional line stays.',
  '- Keep honorifics hyphenated on names (-san, -kun, -chan, -senpai, -sensei, -sama); never turn them into Mr./Miss between classmates. Keep name order as in the glossary. Keep Japanese culture (bento, yukata, cultural festival, senpai) — no Americanisation, no dated memes or modern slang.',
  '- Dialogue: contractions, natural spoken rhythm, a distinct voice per character (blunt, shy, haughty, playful). Interjections and sound effects become natural English ("Huh?", "Ugh", a descriptive verb) instead of romaji like "Ehh?" or "Uuu".',
  '- Speaker attribution and pronouns must be exactly right (never swap who speaks or he/she). Narration keeps one tense and POV.',
  '- American spelling. "Double quotes", em dashes (—) for interruptions, a single ellipsis (…), italics only where the source has emphasis tags.',
].join('\n');

const GERMAN_GUIDE = [
  'GERMAN HOUSE STYLE (published light-novel quality, like professional German LN publishers):',
  '- Natural, flowing German prose, never word for word; Präteritum for past narration; du/Sie chosen per relationship and kept consistent.',
  '- Faithful: nothing cut, condensed or added. Honorifics hyphenated on names (-san, -kun, -chan, -senpai, -sensei). Keep Japanese culture.',
  '- Dialogue sounds spoken and age-appropriate; interjections in natural German ("Hä?", "Ach was"). Correct grammatical gender and agreement.',
  '- „Anführungszeichen“ (closing mark “), Gedankenstrich (–) for interruptions, a single ellipsis (…).',
].join('\n');

const FRENCH_GUIDE = [
  'FRENCH HOUSE STYLE (published light-novel quality, like professional French LN publishers):',
  '- Natural, elegant French prose, never word for word; passé simple for past narration, natural spoken French in dialogue; tu/vous per relationship, kept consistent.',
  '- Faithful: nothing cut, condensed or added. Honorifics hyphenated on names (-san, -kun, -chan, -senpai, -sensei). Keep Japanese culture.',
  '- Correct gender agreement for every character. « Guillemets » with a non-breaking space inside, and a space before ! ? : ; — tiret for dialogue changes where natural.',
].join('\n');

const SPANISH_GUIDE = [
  'SPANISH HOUSE STYLE (published light-novel quality, natural neutral Spanish):',
  '- Natural, flowing Spanish prose, never word for word; neutral Spanish understood across Spain and Latin America; pretérito perfecto simple for past narration, natural spoken Spanish in dialogue; tú/usted per relationship, kept consistent.',
  '- Faithful: nothing cut, condensed or added. Honorifics hyphenated on names (-san, -kun, -chan, -senpai, -sensei). Keep Japanese culture.',
  '- Correct gender agreement for every character (el/la, -o/-a adjectives and participles). Always include opening ¿ and ¡ marks; «comillas angulares» or "comillas" consistently, and raya (—) for dialogue turns where natural.',
].join('\n');

const HINDI_GUIDE = [
  'HINDI HOUSE STYLE (published light-novel quality, modern everyday Hindi):',
  '- Natural spoken Hindustani in Devanagari, never Sanskrit-heavy or bookish. English words a young Indian reader would really say are written in Devanagari (स्टूडेंट, क्लास, एग्ज़ाम, टीचर, प्लान).',
  '- आप for teachers, seniors, elders and strangers; तुम between friends/classmates and from elders to children; never switch inside one speech.',
  '- Correct gendered verbs from the CHARACTERS list (female: जा रही हूँ, male: जा रहा हूँ). Honorifics hyphenated in Devanagari (-सान, -कुन, -चान, -सेनपाई, -सेंसेई). Faithful: nothing cut or added.',
].join('\n');

const CHINESE_GUIDE = [
  'CHINESE HOUSE STYLE (published light-novel quality, Simplified Chinese):',
  '- Fluent, natural 简体中文 light-novel prose, never word for word; lively spoken dialogue with a distinct voice per character.',
  '- Faithful: nothing cut, condensed or added. Names exactly as in the glossary; honorifics as in the glossary rules.',
  '- Chinese punctuation (，。？！“”……——).',
].join('\n');

const JAPANESE_GUIDE = [
  'JAPANESE HOUSE STYLE (published light-novel quality):',
  '- Natural modern Japanese light-novel prose (ライトノベル文体), never translationese; 「」 for dialogue, 『』 nested.',
  '- Keigo level per relationship, consistent per character; first-person pronouns (僕/俺/私/あたし) fixed per character. Faithful: nothing cut or added.',
].join('\n');

/** Full house style for the translation system prompt (fixed per book, so it is prompt-cached). */
export function getTargetStyleGuide(targetLanguage: SupportedLanguage | string): string {
  switch (targetLanguage) {
    case 'Urdu':
      return URDU_GUIDE;
    case 'English':
      return ENGLISH_GUIDE;
    case 'German':
      return GERMAN_GUIDE;
    case 'French':
      return FRENCH_GUIDE;
    case 'Spanish':
      return SPANISH_GUIDE;
    case 'Hindi':
      return HINDI_GUIDE;
    case 'Chinese':
      return CHINESE_GUIDE;
    case 'Japanese':
      return JAPANESE_GUIDE;
    default:
      return `${targetLanguage} HOUSE STYLE: published light-novel quality — natural, polished, faithful (nothing cut or added), honorifics kept on names, correct gender agreement.`;
  }
}

/** Short naming / address rules for the Book Brain analysis, so the bible follows the house style. */
export function getBookBrainTargetRules(targetLanguage: SupportedLanguage | string): string {
  switch (targetLanguage) {
    case 'Urdu':
      return [
        'URDU RULES FOR THE BIBLE (modern Pakistani Urdu + English words in Urdu script, like a good Urdu web novel):',
        '- Names in Urdu script only, same order as the source; Japanese sounds: ou/uu = و (Ryuuen → ریوئن), no Latin letters, honorific NOT part of the name.',
        '- Honorifics policy: kept, hyphen-joined in Urdu script (-سان، -کن، -چان، -سینسے، -سینپائی، -ساما).',
        '- For every character give the address form: آپ (to teachers, seniors, elders, strangers) or تم (friends, classmates, girlfriend, elders to children); تو only for insulting speech.',
        '- Voice: say feminine or masculine verb forms explicitly (e.g. "fem verbs: رہی ہوں، کر دوں گی"); teen girls lively (یار، سچ میں؟), cool characters short and flat.',
        '- Narration: state the first-person narrator\'s gender so his/her verbs stay fixed for the whole book.',
        '- Terms: modern words, English words in Urdu script where young Pakistanis use them (اسٹوڈنٹ کونسل، کلاس روم، ایگزام); never bookish (طالب علم، امتحان، نتائج).',
      ].join('\n');
    case 'English':
      return [
        'ENGLISH RULES FOR THE BIBLE (Yen Press / Seven Seas quality):',
        '- Names romanised consistently (Hepburn, long vowels as in official usage, e.g. Ayanokouji or Ayanokoji — pick one), honorifics kept as -san/-kun/-chan/-senpai/-sensei.',
        '- Voice per character in natural English (contractions, register, verbal tics), no Mr./Miss between classmates.',
        '- Terms: keep Japanese culture words (bento, yukata); translate skills/titles into natural English.',
      ].join('\n');
    case 'Hindi':
      return 'HINDI RULES FOR THE BIBLE: names in Devanagari; honorifics hyphenated (-सान, -कुन, -चान); give आप/तुम per relationship and feminine/masculine verb forms per character; modern everyday Hindi, English words in Devanagari where natural.';
    case 'German':
      return 'GERMAN RULES FOR THE BIBLE: give du/Sie per relationship for each character; honorifics kept (-san, -kun, -chan); natural German voice per character.';
    case 'French':
      return 'FRENCH RULES FOR THE BIBLE: give tu/vous per relationship for each character and gender agreement; honorifics kept (-san, -kun, -chan); natural French voice per character.';
    case 'Spanish':
      return 'SPANISH RULES FOR THE BIBLE: give tú/usted per relationship for each character and gender agreement; honorifics kept (-san, -kun, -chan); natural neutral Spanish voice per character.';
    default:
      return `${targetLanguage} RULES FOR THE BIBLE: consistent names in ${targetLanguage} script, honorifics policy, register/pronouns per relationship, gendered forms per character.`;
  }
}

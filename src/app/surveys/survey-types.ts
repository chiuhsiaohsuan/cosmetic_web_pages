/** 問卷 (schema 088): shared by the 填寫 page, 會員中心 and 後台 › 問卷. */
export type QuestionType = 'section' | 'single' | 'multi' | 'dropdown' | 'text' | 'textarea' | 'number' | 'date' | 'rating' | 'nps';
export interface SurveyOption { id?: string | null; label: string; hidden?: boolean; }
export interface QuestionConfig {
  options?: SurveyOption[]; allowOther?: boolean; format?: 'plain' | 'email' | 'phone';
  min?: number | null; max?: number | null; low?: string | null; high?: string | null;
}
export interface SurveyQuestion { id?: string | null; type: QuestionType; title: string; help?: string | null; required?: boolean; config?: QuestionConfig | null; hidden?: boolean; }

/** The editor's question types, in the order shown, with SurveyCake-like groups. */
export const QUESTION_GROUPS: ReadonlyArray<{ label: string; types: ReadonlyArray<{ type: QuestionType; label: string; icon: string }> }> = [
  { label: '選擇題', types: [{ type: 'single', label: '單選題', icon: '◉' }, { type: 'multi', label: '複選題', icon: '☑' }, { type: 'dropdown', label: '下拉選單', icon: '▾' }] },
  { label: '輸入題', types: [{ type: 'text', label: '單行文字', icon: 'T' }, { type: 'textarea', label: '多行文字', icon: '¶' }, { type: 'number', label: '數字題', icon: '#' }, { type: 'date', label: '日期題', icon: '📅' }] },
  { label: '評分題', types: [{ type: 'rating', label: '星級評分', icon: '★' }, { type: 'nps', label: '推薦分數 0–10', icon: '⓾' }] },
  { label: '內容', types: [{ type: 'section', label: '分類標題', icon: '§' }] },
];
export const TYPE_LABEL: Record<QuestionType, string> = Object.fromEntries(QUESTION_GROUPS.flatMap((g) => g.types.map((t) => [t.type, t.label]))) as Record<QuestionType, string>;
export const CHOICE_TYPES: ReadonlyArray<QuestionType> = ['single', 'multi', 'dropdown'];

/** Answers keyed by question id: {choice, other} / {choices, other} / text / number (as typed) / date / score. */
export type ChoiceAnswer = { choice?: string | null; choices?: string[]; other?: string };
export type AnswerValue = ChoiceAnswer | string | number | null;
export type Answers = Record<string, AnswerValue>;

/** An empty answer for each question (what the form starts from). */
export function blankAnswers(questions: SurveyQuestion[]): Answers {
  const a: Answers = {};
  for (const q of questions) {
    if (!q.id || q.type === 'section') continue;
    a[q.id] = q.type === 'multi' ? { choices: [], other: '' } : q.type === 'single' || q.type === 'dropdown' ? { choice: null, other: '' } : q.type === 'rating' || q.type === 'nps' ? null : '';
  }
  return a;
}

/** The answers as the API takes them (empty ones left out, numbers trimmed). */
export function answersPayload(questions: SurveyQuestion[], answers: Answers): Answers {
  const out: Answers = {};
  for (const q of questions) {
    if (!q.id || q.type === 'section') continue;
    const v = answers[q.id];
    if (v == null || v === '') continue;
    if (typeof v === 'object') {
      const c = v as ChoiceAnswer, other = (c.other || '').trim();
      if (q.type === 'multi') { if ((c.choices || []).length || other) out[q.id] = other ? { choices: c.choices || [], other } : { choices: c.choices || [] }; }
      else if (c.choice === 'other') out[q.id] = { choice: 'other', other };
      else if (c.choice) out[q.id] = { choice: c.choice };
    } else out[q.id] = typeof v === 'string' ? v.trim() : v;
  }
  return out;
}

/** The first required question left empty, or null. */
export function missingRequired(questions: SurveyQuestion[], answers: Answers): SurveyQuestion | null {
  const given = answersPayload(questions, answers);
  return questions.find((q) => q.required && q.type !== 'section' && q.id && given[q.id] == null) ?? null;
}

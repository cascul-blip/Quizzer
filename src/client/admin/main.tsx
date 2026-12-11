import type { TargetedPointerEvent } from "preact";
import { render } from "preact";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import type { ZodType } from "zod";
import { ApiError, AudioUpload, ImageUpload, MusicLibrary, ServerInfo } from "../../shared/api-schemas.ts";
import { MUSIC_TRACKS } from "../../shared/music-tracks.ts";
import type { AudioRef } from "../../shared/quiz-constants.ts";
import {
  DEFAULT_TIME_LIMIT,
  MAX_IMAGE_SIDE,
  MAX_MEDIA_BYTES,
  MAX_OPTIONS,
  MAX_PIN_SPOTS,
  MIN_OPTIONS,
  newId,
  pinLabel,
  QUIZ_REVISION_HEADER,
  TF_OPTIONS,
  TIME_LIMITS,
} from "../../shared/quiz-constants.ts";
import type { QuestionType, QuizSummary } from "../../shared/quiz-schema.ts";
import { formatZodError, Quiz, QuizDraft, QuizSummaries, SavedQuiz } from "../../shared/quiz-schema.ts";
import { PinBoard } from "../shared/pin.tsx";
import { Tex } from "../shared/tex.tsx";
import { optionColor, Shape, Toast } from "../shared/ui.tsx";
import type { Draft, EditableQuestion } from "./save-quiz-draft.ts";
import { saveQuizDraft, toDraft } from "./save-quiz-draft.ts";

async function request(path: string, init?: RequestInit): Promise<Response> {
  const res = await fetch(path, init);
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const parsed = ApiError.safeParse(await res.json());
      if (parsed.success) message = parsed.data.error;
    } catch {
      // why: a non-JSON error body keeps the status text as the message
    }
    throw Object.assign(new Error(message), { status: res.status });
  }
  return res;
}

async function api<T>({ path, schema, init }: { path: string; schema: ZodType<T>; init?: RequestInit }): Promise<T> {
  const res = await request(path, init);
  const data: unknown = await res.json();
  return schema.parse(data);
}

const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "content-type": "application/json" },
  body: JSON.stringify(body),
});

function openHost(quizId?: string) {
  window.open(quizId ? `/host?quiz=${encodeURIComponent(quizId)}` : "/host", "quizzer-host");
}

function useHashRoute(): string {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const on = () => setHash(location.hash);
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return hash;
}

function App() {
  const hash = useHashRoute();
  const [toast, setToast] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState(false);

  useEffect(() => {
    fetch("/api/info").then((r) => r.status === 403 && setForbidden(true));
  }, []);

  if (forbidden) {
    return (
      <div class="forbidden">
        <h1>Admin is only available on the host computer</h1>
        <p>
          Open <code>http://localhost:{location.port || 80}/admin</code> on the computer running Quizzer.
        </p>
      </div>
    );
  }

  const edit = hash.match(/^#\/edit\/(.+)$/);
  return (
    <>
      {edit ? <Editor key={edit[1]} id={decodeURIComponent(edit[1]!)} notify={setToast} /> : <Library notify={setToast} />}
      <Toast message={toast} onDone={() => setToast(null)} />
    </>
  );
}

function Library({ notify }: { notify: (m: string) => void }) {
  const [quizzes, setQuizzes] = useState<QuizSummary[] | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const importRef = useRef<HTMLInputElement>(null);

  const load = () =>
    api({ path: "/api/quizzes", schema: QuizSummaries })
      .then(setQuizzes)
      .catch((e: unknown) => notify(e instanceof Error ? e.message : String(e)));

  useEffect(() => {
    load();
    api({ path: "/api/info", schema: ServerInfo }).then(setInfo, () => {});
    // why: agents may edit quizzes via MCP while this page is open
    const onFocus = () => load();
    window.addEventListener("focus", onFocus);
    return () => window.removeEventListener("focus", onFocus);
  }, []);

  async function create() {
    const title = prompt("Quiz title:");
    if (!title?.trim()) return;
    try {
      const q = await api({ path: "/api/quizzes", schema: Quiz, init: jsonInit("POST", { title: title.trim() }) });
      location.hash = `#/edit/${q.id}`;
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  }

  async function importFile(file: File) {
    try {
      const data: unknown = JSON.parse(await file.text());
      const draft = QuizDraft.safeParse(data);
      if (!draft.success) throw new Error(formatZodError(draft.error));
      const q = await api({ path: "/api/quizzes", schema: Quiz, init: jsonInit("POST", draft.data) });
      notify(`Imported "${q.title}"`);
      load();
    } catch (e) {
      notify(`Import failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  async function duplicate(id: string) {
    try {
      await request("/api/quizzes/" + encodeURIComponent(id) + "/duplicate", { method: "POST" });
      load();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  }

  async function remove(q: QuizSummary) {
    if (!confirm(`Delete "${q.title}"? This cannot be undone.`)) return;
    try {
      await request("/api/quizzes/" + encodeURIComponent(q.id), { method: "DELETE" });
      load();
    } catch (e) {
      notify(e instanceof Error ? e.message : String(e));
    }
  }

  return (
    <div class="page">
      <header class="page-head">
        <div>
          <h1 class="brand">Quizzer</h1>
          <p class="sub">Your quizzes. Host one to put it on the big screen.</p>
        </div>
        <div class="actions">
          <button class="btn" onClick={() => openHost()}>
            Open host screen
          </button>
          <button class="btn" onClick={() => importRef.current?.click()}>
            Import JSON
          </button>
          <button class="btn primary" onClick={create}>
            + New quiz
          </button>
          <input
            ref={importRef}
            type="file"
            accept="application/json,.json"
            hidden
            onChange={(e) => {
              const f = e.currentTarget.files?.[0];
              if (f) void importFile(f);
              e.currentTarget.value = "";
            }}
          />
        </div>
      </header>

      {quizzes === null ? (
        <p class="empty">Loading…</p>
      ) : quizzes.length === 0 ? (
        <div class="empty">
          <p>No quizzes yet.</p>
          <p>
            Create one with <b>+ New quiz</b>, import a JSON file, or ask an AI agent connected over MCP (see below).
          </p>
        </div>
      ) : (
        <ul class="quiz-grid">
          {quizzes.map((q) => (
            <li key={q.id} class={`quiz-card ${q.error ? "broken" : ""}`}>
              <div class="quiz-card-body">
                <h2>{q.title}</h2>
                {q.error ? (
                  <p class="error-text">Can't read this file: {q.error}</p>
                ) : (
                  <>
                    {q.description && <p class="desc">{q.description}</p>}
                    <p class="meta">
                      {q.questionCount} question{q.questionCount === 1 ? "" : "s"} · updated {new Date(q.updatedAt).toLocaleString()}
                    </p>
                  </>
                )}
              </div>
              <div class="quiz-card-actions">
                {!q.error && (
                  <>
                    <button class="btn primary" disabled={q.questionCount === 0} onClick={() => openHost(q.id)}>
                      ▶ Host
                    </button>
                    <a class="btn" href={`#/edit/${encodeURIComponent(q.id)}`}>
                      Edit
                    </a>
                    <button class="btn" onClick={() => duplicate(q.id)}>
                      Duplicate
                    </button>
                    <a class="btn" href={`/api/quizzes/${encodeURIComponent(q.id)}`} download={`${q.id}.json`}>
                      Export
                    </a>
                  </>
                )}
                <button class="btn danger" onClick={() => remove(q)}>
                  Delete
                </button>
              </div>
            </li>
          ))}
        </ul>
      )}

      {info && <MusicPanel dir={info.musicDir} />}
      {info && <InfoPanel info={info} notify={notify} />}
    </div>
  );
}

function MusicPanel({ dir }: { dir: string }) {
  const [files, setFiles] = useState<Record<string, string>>({});
  useEffect(() => {
    api({ path: "/api/music", schema: MusicLibrary }).then(
      (r) => setFiles(r.files),
      () => {},
    );
  }, []);
  return (
    <section class="info">
      <h2>Background music</h2>
      <p>
        Each game mode has built-in music. To use your own, put an audio file (MP3, OGG, M4A, WAV…) named after the track in <code>{dir}</code>, for example{" "}
        <code>submarine-chase.mp3</code>. It replaces that track the next time the host screen loads. Use music you have the rights to (royalty-free or Creative
        Commons).
      </p>
      <table class="music-table">
        <thead>
          <tr>
            <th>Mode</th>
            <th>Screen</th>
            <th>File name</th>
            <th>Playing</th>
          </tr>
        </thead>
        <tbody>
          {MUSIC_TRACKS.map((t) => (
            <tr key={t.id}>
              <td>{t.mode}</td>
              <td>{t.screen}</td>
              <td>
                <code>{t.id}.mp3</code>
              </td>
              <td>{files[t.id] ? <b>Your file</b> : "Built-in"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}

function shellQuote(arg: string): string {
  return /^[\w@%+=:,./\\-]+$/.test(arg) ? arg : `"${arg.replace(/(["\\$`])/g, "\\$1")}"`;
}

function InfoPanel({ info, notify }: { info: ServerInfo; notify: (m: string) => void }) {
  const stdio = `claude mcp add quizzer -- ${info.mcp.stdioCommand.map(shellQuote).join(" ")}`;
  const http = `claude mcp add --transport http quizzer ${info.mcp.httpUrl}`;
  const [cmd, ...args] = info.mcp.stdioCommand;
  const desktop = JSON.stringify({ mcpServers: { quizzer: { command: cmd, args } } }, null, 2);
  const copy = (text: string) =>
    navigator.clipboard?.writeText(text).then(
      () => notify("Copied"),
      () => notify("Copy failed, select the text instead"),
    );
  return (
    <section class="info">
      <h2>Connect an AI agent (MCP)</h2>
      <p>
        Agents can list, create, edit and delete quizzes. Use the <b>stdio</b> command (works even when Quizzer isn't running) or the <b>HTTP</b> endpoint while
        it's running.
      </p>
      <Snippet label="Claude Code (stdio)" text={stdio} onCopy={copy} />
      <Snippet label="Claude Code (HTTP, while running)" text={http} onCopy={copy} />
      <Snippet label="Claude Desktop / other clients (JSON config)" text={desktop} onCopy={copy} />
      <p class="meta">
        Data folder: <code>{info.dataDir}</code> · Players join at <code>{info.joinUrl}</code> · v{info.version}
      </p>
    </section>
  );
}

function Snippet({ label, text, onCopy }: { label: string; text: string; onCopy: (t: string) => void }) {
  return (
    <div class="snippet">
      <div class="snippet-head">
        <span>{label}</span>
        <button class="btn tiny" onClick={() => onCopy(text)}>
          Copy
        </button>
      </div>
      <pre>
        <code>{text}</code>
      </pre>
    </div>
  );
}

const questionTypeLabels = {
  multiple_choice: "Multiple choice",
  true_false: "True / False",
  text: "Type the answer",
  pin: "Pin on picture",
  audio: "Audio",
} satisfies Record<QuestionType, string>;

function isQuestionType(value: string): value is QuestionType {
  return Object.hasOwn(questionTypeLabels, value);
}

function blankQuestion(type: QuestionType, taken: Set<string>): EditableQuestion {
  let id: string;
  do id = "q" + newId(5);
  while (taken.has(id));
  if (type === "true_false") return { id, type, text: "", timeLimitSec: DEFAULT_TIME_LIMIT, options: [...TF_OPTIONS], correct: [0] };
  if (type === "text") return { id, type, text: "", timeLimitSec: DEFAULT_TIME_LIMIT, options: [""], correct: [0] };
  if (type === "pin") return { id, type, text: "", timeLimitSec: PIN_TIME_LIMIT_SEC, options: [], spots: [], correct: [] };
  return { id, type, text: "", timeLimitSec: DEFAULT_TIME_LIMIT, options: ["", "", "", ""], correct: [] };
}

/** why: pin questions take longer: find the spot, drag, submit. */
const PIN_TIME_LIMIT_SEC = 30;

function questionIssues(q: EditableQuestion): string[] {
  const issues: string[] = [];
  if (!q.text.trim()) issues.push("Question text is empty");
  if (q.type === "audio" && !q.audio) issues.push("Add an MP3 clip");
  if (q.type === "pin") {
    if (!q.image) issues.push("Add the picture to pin on");
    if (q.options.length < MIN_OPTIONS) issues.push(`Click the picture to add at least ${MIN_OPTIONS} spots`);
    if (q.options.some((o) => !o.trim())) issues.push("Give every spot a label");
    if (new Set(q.options.map((o) => o.trim())).size !== q.options.length) issues.push("Spot labels must be different");
    if (q.correct.length !== 1) issues.push("Mark the spot that is the answer");
    return issues;
  }
  if (q.options.some((o) => !o.trim())) issues.push("Fill in every answer option (or remove empty ones)");
  if (q.type !== "text" && q.correct.length === 0) issues.push("Mark at least one correct answer");
  return issues;
}

function Editor({ id, notify }: { id: string; notify: (m: string) => void }) {
  const [saved, setSaved] = useState<SavedQuiz | null>(null);
  const [draft, renderDraft] = useState<Draft | null>(null);
  const latest = useRef<Draft | null>(null);
  function setDraft(next: Draft) {
    latest.current = next;
    renderDraft(next);
  }
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [audioUploads, setAudioUploads] = useState<ReadonlySet<string>>(() => new Set());
  const uploadingAudio = audioUploads.size > 0;

  useEffect(() => {
    api({ path: `/api/quizzes/${encodeURIComponent(id)}`, schema: SavedQuiz })
      .then((q) => {
        setSaved(q);
        setDraft(toDraft(q));
      })
      .catch((e: unknown) => setLoadError(e instanceof Error ? e.message : String(e)));
  }, [id]);

  const dirty = useMemo(() => !!saved && !!draft && JSON.stringify(toDraft(saved)) !== JSON.stringify(draft), [saved, draft]);
  const issueCount = draft ? draft.questions.reduce((n, q) => n + questionIssues(q).length, 0) + (draft.title.trim() ? 0 : 1) : 0;

  useEffect(() => {
    const warn = (e: BeforeUnloadEvent) => {
      if (dirty) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [dirty]);

  async function save(): Promise<boolean> {
    if (!latest.current || !saved || saving || uploadingAudio) return false;
    setSaving(true);
    try {
      const result = await saveQuizDraft(
        () => latest.current!,
        saved.revision,
        (submitted, revision) => {
          const init = jsonInit("PUT", { ...submitted, createdAt: saved.createdAt, updatedAt: saved.updatedAt });
          if (revision !== undefined) init.headers = { ...init.headers, [QUIZ_REVISION_HEADER]: revision };
          return api({ path: `/api/quizzes/${encodeURIComponent(id)}`, schema: SavedQuiz, init });
        },
        () => confirm("This quiz changed since you opened it. Save your current draft over those changes?"),
      );
      if (!result) {
        notify("Not saved: the quiz was changed somewhere else");
        return false;
      }
      setSaved(result.saved);
      setDraft(result.draft);
      notify(result.allSaved ? "Saved" : "Earlier edits saved. Your latest edits are still open.");
      return result.allSaved;
    } catch (e) {
      if (e instanceof Error && "status" in e && e.status === 404) {
        notify("This quiz was deleted. Your draft is still open.");
        return false;
      }
      notify(`Not saved: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    } finally {
      setSaving(false);
    }
  }

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        if (dirty && !saving && issueCount === 0) void save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  });

  if (loadError) {
    return (
      <div class="page">
        <a href="#/">← All quizzes</a>
        <p class="error-text">{loadError}</p>
      </div>
    );
  }
  if (!draft) return <div class="page">Loading…</div>;

  const set = (patch: Partial<Draft>) => setDraft({ ...draft, ...patch });
  const setQ = (i: number, q: EditableQuestion) => set({ questions: draft.questions.map((x, j) => (j === i ? q : x)) });
  const taken = new Set(draft.questions.map((q) => q.id));

  function move(i: number, delta: number) {
    const qs = [...draft!.questions];
    const j = i + delta;
    if (j < 0 || j >= qs.length) return;
    [qs[i], qs[j]] = [qs[j]!, qs[i]!];
    set({ questions: qs });
  }

  return (
    <div class="page editor">
      <header class="editor-bar">
        <a
          href="#/"
          onClick={(e) => {
            if (dirty && !confirm("Discard unsaved changes?")) e.preventDefault();
          }}
        >
          ← All quizzes
        </a>
        <div class="spacer" />
        <span class={`save-state ${dirty ? "dirty" : ""}`}>
          {uploadingAudio
            ? "Uploading audio…"
            : issueCount > 0
              ? `${issueCount} thing${issueCount === 1 ? "" : "s"} to fix`
              : dirty
                ? "Unsaved changes"
                : "All changes saved"}
        </span>
        <button
          class="btn"
          disabled={saving || uploadingAudio || draft.questions.length === 0}
          onClick={async () => {
            if (dirty && issueCount > 0) return notify("Fix the quiz before hosting");
            if (dirty && !(await save())) return;
            openHost(id);
          }}
        >
          ▶ Host
        </button>
        <button class="btn primary" disabled={!dirty || saving || uploadingAudio || issueCount > 0} onClick={() => void save()} title="Ctrl+S">
          {saving ? "Saving…" : "Save"}
        </button>
      </header>

      <section class="quiz-meta">
        <label class="field">
          <span>Title</span>
          <input class="title-input" value={draft.title} maxLength={120} onInput={(e) => set({ title: e.currentTarget.value })} />
        </label>
        <label class="field">
          <span>Description (optional)</span>
          <textarea rows={2} maxLength={1000} value={draft.description} onInput={(e) => set({ description: e.currentTarget.value })} />
        </label>
        <div class="toggles">
          <label>
            <input
              type="checkbox"
              checked={draft.settings.shuffleQuestions}
              onChange={(e) => set({ settings: { ...draft.settings, shuffleQuestions: e.currentTarget.checked } })}
            />
            Shuffle question order by default
          </label>
          <label>
            <input
              type="checkbox"
              checked={draft.settings.shuffleAnswers}
              onChange={(e) => set({ settings: { ...draft.settings, shuffleAnswers: e.currentTarget.checked } })}
            />
            Shuffle answer positions by default
          </label>
        </div>
      </section>

      <ol class="questions">
        {draft.questions.map((q, i) => (
          <QuestionEditor
            key={q.id}
            q={q}
            index={i}
            count={draft.questions.length}
            audioUploading={audioUploads.has(q.id)}
            saving={saving}
            setAudioUploads={setAudioUploads}
            onChange={(nq) => setQ(i, nq)}
            onUpdateCurrentQuestion={(fn) => {
              const d = latest.current;
              if (d) setDraft({ ...d, questions: d.questions.map((x) => (x.id === q.id ? fn(x) : x)) });
            }}
            onMove={(d) => move(i, d)}
            onDuplicate={() => {
              const copy = { ...structuredClone(q), id: blankQuestion(q.type, taken).id };
              const qs = [...draft.questions];
              qs.splice(i + 1, 0, copy);
              set({ questions: qs });
            }}
            onDelete={() => {
              if (q.text.trim() && !confirm("Delete this question?")) return;
              set({ questions: draft.questions.filter((_, j) => j !== i) });
            }}
            notify={notify}
          />
        ))}
      </ol>

      <div class="add-row">
        <button class="btn" onClick={() => set({ questions: [...draft.questions, blankQuestion("multiple_choice", taken)] })}>
          + Multiple choice
        </button>
        <button class="btn" onClick={() => set({ questions: [...draft.questions, blankQuestion("true_false", taken)] })}>
          + True / False
        </button>
        <button class="btn" onClick={() => set({ questions: [...draft.questions, blankQuestion("text", taken)] })}>
          + Type the answer
        </button>
        <button class="btn" onClick={() => set({ questions: [...draft.questions, blankQuestion("pin", taken)] })}>
          + Pin on picture
        </button>
        <button class="btn" onClick={() => set({ questions: [...draft.questions, blankQuestion("audio", taken)] })}>
          + Audio
        </button>
      </div>
    </div>
  );
}

/** why: the server already shrinks images for phones; this only rescues files too big to upload. */
async function shrinkImageForUpload(file: File): Promise<Blob> {
  if (file.size <= MAX_MEDIA_BYTES || file.type === "image/gif") return file; // why: GIFs may be animated
  try {
    const bmp = await createImageBitmap(file);
    const scale = Math.min(1, MAX_IMAGE_SIDE / Math.max(bmp.width, bmp.height));
    const canvas = document.createElement("canvas");
    canvas.width = Math.round(bmp.width * scale);
    canvas.height = Math.round(bmp.height * scale);
    canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
    bmp.close();
    const encode = (type: string) => new Promise<Blob | null>((res) => canvas.toBlob(res, type, 0.85));
    let out = await encode("image/webp");
    if (out?.type !== "image/webp") out = await encode("image/jpeg"); // why: browsers without WebP encoding may return a different MIME type.
    return out && out.size < file.size ? out : file;
  } catch {
    return file;
  }
}

function QuestionEditor(props: {
  q: EditableQuestion;
  index: number;
  count: number;
  audioUploading: boolean;
  saving: boolean;
  setAudioUploads: (update: (uploads: ReadonlySet<string>) => ReadonlySet<string>) => void;
  onChange: (q: EditableQuestion) => void;
  /** why: applied by id after an await so edits made meanwhile survive; dropped if the question is gone. */
  onUpdateCurrentQuestion: (update: (q: EditableQuestion) => EditableQuestion) => void;
  onMove: (delta: number) => void;
  onDuplicate: () => void;
  onDelete: () => void;
  notify: (m: string) => void;
}) {
  const { q, index, count, onChange, onUpdateCurrentQuestion, notify } = props;
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const issues = questionIssues(q);
  const multi = q.correct.length > 1;

  function setType(type: QuestionType) {
    if (type === q.type) return;
    const { spots: _, audio: _audio, ...rest } = q;
    if ((type === "audio" || type === "multiple_choice") && (q.type === "audio" || q.type === "multiple_choice")) {
      onChange({ ...rest, type });
      return;
    }
    if (type === "true_false") onChange({ ...rest, type, options: [...TF_OPTIONS], correct: [0] });
    else if (type === "text") onChange({ ...rest, type, options: [""], correct: [0] });
    else if (type === "pin") onChange({ ...rest, type, options: [], spots: [], correct: [], timeLimitSec: Math.max(q.timeLimitSec, PIN_TIME_LIMIT_SEC) });
    else onChange({ ...rest, type, options: ["", "", "", ""], correct: [] });
  }

  function toggleCorrect(i: number) {
    if (q.type === "true_false") return onChange({ ...q, correct: [i] });
    const set = new Set(q.correct);
    if (set.has(i)) set.delete(i);
    else set.add(i);
    onChange({ ...q, correct: [...set].sort((a, b) => a - b) });
  }

  function removeOption(i: number) {
    const options = q.options.filter((_, j) => j !== i);
    const correct = q.type === "text" ? options.map((_, j) => j) : q.correct.filter((c) => c !== i).map((c) => (c > i ? c - 1 : c));
    onChange({ ...q, options, correct, ...(q.spots ? { spots: q.spots.filter((_, j) => j !== i) } : {}) });
  }

  async function upload(file: File) {
    setUploading(true);
    try {
      const body = await shrinkImageForUpload(file);
      const { ref } = await api({ path: "/api/media", schema: ImageUpload, init: { method: "POST", headers: { "content-type": body.type }, body } });
      onUpdateCurrentQuestion((current) => ({ ...current, image: ref }));
    } catch (e) {
      notify(`Image upload failed: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setUploading(false);
    }
  }

  return (
    <li class="q-card">
      <div class="q-card-head">
        <span class="q-num">Q{index + 1}</span>
        <select
          value={q.type}
          onChange={(e) => {
            const type = e.currentTarget.value;
            if (isQuestionType(type)) setType(type);
          }}
          aria-label="Question type"
        >
          {Object.entries(questionTypeLabels).map(([type, label]) => (
            <option key={type} value={type}>
              {label}
            </option>
          ))}
        </select>
        <label class="inline">
          ⏱
          <select value={q.timeLimitSec} onChange={(e) => onChange({ ...q, timeLimitSec: Number(e.currentTarget.value) })} aria-label="Time limit">
            {[...new Set([...TIME_LIMITS, q.timeLimitSec])]
              .sort((a, b) => a - b)
              .map((t) => (
                <option key={t} value={t}>
                  {t} s
                </option>
              ))}
          </select>
        </label>
        <div class="spacer" />
        <button class="icon" title="Move up" aria-label="Move up" disabled={index === 0} onClick={() => props.onMove(-1)}>
          ↑
        </button>
        <button class="icon" title="Move down" aria-label="Move down" disabled={index === count - 1} onClick={() => props.onMove(1)}>
          ↓
        </button>
        <button class="icon" title="Duplicate" aria-label="Duplicate question" onClick={props.onDuplicate}>
          ⧉
        </button>
        <button class="icon danger" title="Delete" aria-label="Delete question" onClick={props.onDelete}>
          🗑
        </button>
      </div>

      <textarea
        class="q-text-input"
        rows={2}
        maxLength={300}
        placeholder="Type your question…"
        value={q.text}
        onInput={(e) => onChange({ ...q, text: e.currentTarget.value })}
      />
      <TexPreview q={q} />

      <div class="image-row">
        {q.image && q.type === "pin" ? (
          <button class="btn tiny" disabled={uploading} onClick={() => fileRef.current?.click()}>
            {uploading ? "Uploading…" : "🖼 Replace picture"}
          </button>
        ) : q.image ? (
          <div class="thumb">
            <img src={`/${q.image}`} alt="" />
            <button class="btn tiny" onClick={() => onChange({ ...q, image: undefined })}>
              Remove image
            </button>
          </div>
        ) : (
          <button class="btn tiny" disabled={uploading} onClick={() => fileRef.current?.click()}>
            {uploading ? "Uploading…" : q.type === "pin" ? "🖼 Add the picture to pin on" : "🖼 Add image"}
          </button>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={(e) => {
            const f = e.currentTarget.files?.[0];
            if (f) void upload(f);
            e.currentTarget.value = "";
          }}
        />
      </div>
      {q.type === "audio" && (
        <QuestionAudioEditor
          questionId={q.id}
          audio={q.audio}
          uploading={props.audioUploading}
          saving={props.saving}
          setUploads={props.setAudioUploads}
          update={onUpdateCurrentQuestion}
          notify={notify}
        />
      )}

      {q.type === "text" && <div class="note">Accepted answers. Case and plural endings (Airplanes / airplane) are ignored.</div>}
      {q.type === "pin" ? (
        <PinSpotsEditor q={q} onChange={onChange} onRemove={removeOption} />
      ) : (
        <div class="options">
          {q.options.map((opt, i) => {
            const c = optionColor(q.type, i);
            const isCorrect = q.correct.includes(i);
            return (
              <div key={i} class={`option opt-${c} ${isCorrect ? "correct" : ""}`}>
                {q.type !== "text" && <Shape index={c} />}
                {q.type === "true_false" ? (
                  <span class="tf-label">{opt}</span>
                ) : (
                  <input
                    value={opt}
                    maxLength={120}
                    placeholder={q.type === "text" ? (i === 0 ? "Correct answer" : "Another accepted answer") : `Answer ${i + 1}`}
                    onInput={(e) => onChange({ ...q, options: q.options.map((o, j) => (j === i ? e.currentTarget.value : o)) })}
                  />
                )}
                {q.type !== "text" && (
                  <label class="correct-toggle" title={q.type === "true_false" ? "Correct answer" : "Counts as correct"}>
                    <input
                      type={q.type === "true_false" ? "radio" : "checkbox"}
                      name={`correct-${q.id}`}
                      checked={isCorrect}
                      onChange={() => toggleCorrect(i)}
                    />
                    <span>✓</span>
                  </label>
                )}
                {(q.type === "text" ? q.options.length > 1 : (q.type === "multiple_choice" || q.type === "audio") && q.options.length > MIN_OPTIONS) && (
                  <button class="opt-remove" title="Remove answer" aria-label={`Remove answer ${i + 1}`} onClick={() => removeOption(i)}>
                    ×
                  </button>
                )}
              </div>
            );
          })}
        </div>
      )}
      <div class="q-foot">
        {q.type !== "true_false" && q.type !== "pin" && q.options.length < MAX_OPTIONS && (
          <button
            class="btn tiny"
            onClick={() => onChange({ ...q, options: [...q.options, ""], ...(q.type === "text" ? { correct: [...q.options, ""].map((_, j) => j) } : {}) })}
          >
            {q.type === "text" ? "+ Add accepted answer" : "+ Add answer"}
          </button>
        )}
        {multi && <span class="note">{q.correct.length} correct answers: picking any of them counts.</span>}
        {issues.length > 0 && <span class="issues">⚠ {issues.join(" · ")}</span>}
      </div>
    </li>
  );
}

function QuestionAudioEditor({
  questionId,
  audio,
  uploading,
  saving,
  setUploads,
  update,
  notify,
}: {
  questionId: string;
  audio: AudioRef | undefined;
  uploading: boolean;
  saving: boolean;
  setUploads: (update: (uploads: ReadonlySet<string>) => ReadonlySet<string>) => void;
  update: (updateQuestion: (q: EditableQuestion) => EditableQuestion) => void;
  notify: (message: string) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  const currentUpload = useRef<AbortController | null>(null);
  function clearUpload() {
    setUploads((uploads) => {
      const remaining = new Set(uploads);
      remaining.delete(questionId);
      return remaining;
    });
  }
  useLayoutEffect(
    () => () => {
      if (!currentUpload.current) return;
      currentUpload.current.abort();
      clearUpload();
    },
    [questionId, setUploads],
  );

  async function upload(file: File) {
    if (saving) return;
    if (file.size > MAX_MEDIA_BYTES) return notify("Audio upload failed. The MP3 exceeds 5 MB.");
    currentUpload.current?.abort();
    const attempt = new AbortController();
    currentUpload.current = attempt;
    setUploads((uploads) => new Set(uploads).add(questionId));
    try {
      const response = await request("/api/media/audio", { method: "POST", body: file, signal: attempt.signal });
      const data: unknown = await response.json();
      if (attempt.signal.aborted) return;
      const result = AudioUpload.safeParse(data);
      if (!result.success) throw new Error("The server sent an invalid MP3 upload response.");
      const { ref, minTimeLimitSec } = result.data;
      update((q) => (q.type === "audio" ? { ...q, audio: ref, timeLimitSec: Math.max(q.timeLimitSec, minTimeLimitSec) } : q));
    } catch (error) {
      if (!attempt.signal.aborted && error instanceof Error) notify(`Audio upload failed: ${error.message}`);
    } finally {
      if (currentUpload.current === attempt && !attempt.signal.aborted) {
        currentUpload.current = null;
        clearUpload();
      }
    }
  }

  return (
    <div class="image-row">
      <button class="btn tiny" disabled={saving || uploading} onClick={() => input.current?.click()}>
        {uploading ? "Uploading…" : audio ? "Replace MP3" : "Add MP3"}
      </button>
      {audio && <audio key={audio} src={`/${audio}`} preload="none" controls aria-label="Preview audio clip" />}
      <input
        ref={input}
        type="file"
        accept=".mp3,audio/mpeg"
        aria-label="MP3 clip"
        hidden
        onChange={(e) => {
          const file = e.currentTarget.files?.[0];
          if (file) void upload(file);
          e.currentTarget.value = "";
        }}
      />
      <span class="note">The time limit includes two plays, a 3-second pause, and 5 seconds to answer.</span>
    </div>
  );
}

function PinSpotsEditor({ q, onChange, onRemove }: { q: EditableQuestion; onChange: (q: EditableQuestion) => void; onRemove: (i: number) => void }) {
  const board = useRef<HTMLDivElement>(null);
  const drag = useRef<{ i: number; x0: number; y0: number; moved: boolean } | null>(null);
  const spots = q.spots ?? [];
  const full = spots.length >= MAX_PIN_SPOTS;

  const setAnswer = (i: number) => onChange({ ...q, correct: [i] });
  function addSpot(xFraction: number, yFraction: number) {
    if (full) return;
    let n = 0;
    while (q.options.includes(pinLabel(n))) n++;
    onChange({ ...q, spots: [...spots, { x: xFraction, y: yFraction }], options: [...q.options, pinLabel(n)] });
  }

  const onDown = (e: TargetedPointerEvent<HTMLDivElement>) => {
    const el = e.target instanceof Element ? e.target.closest("[data-spot]") : null;
    if (!el) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { i: Number(el.getAttribute("data-spot")), x0: e.clientX, y0: e.clientY, moved: false };
  };
  const onMove = (e: PointerEvent) => {
    const d = drag.current;
    const rect = board.current?.getBoundingClientRect();
    if (!d || !rect || rect.width <= 0) return;
    if (!d.moved && Math.hypot(e.clientX - d.x0, e.clientY - d.y0) < 4) return;
    d.moved = true;
    const clamp = (v: number) => Math.round(Math.max(0, Math.min(1, v)) * 1000) / 1000;
    const at = { x: clamp((e.clientX - rect.left) / rect.width), y: clamp((e.clientY - rect.top) / rect.height) };
    onChange({ ...q, spots: spots.map((s, j) => (j === d.i ? at : s)) });
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d && !d.moved) setAnswer(d.i);
  };

  if (!q.image) return <p class="note">Add the picture first, then click on it to place the spots players can pin.</p>;
  return (
    <div class="pin-editor">
      <div class="pin-editor-board" onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp} onPointerCancel={() => (drag.current = null)}>
        <PinBoard image={q.image} spots={spots} labels={q.options} correctSpotIndexes={q.correct} boardRef={board} onImageClick={addSpot} />
      </div>
      <p class="note">
        {full ? `That's the most spots (${MAX_PIN_SPOTS}). ` : "Click the picture to add a spot. "}
        Drag a spot to move it; click it to make it the answer. Extra spots are distractors. To ask about another spot on the same picture, duplicate this
        question (⧉).
      </p>
      {spots.length > 0 && (
        <ol class="pin-spot-list">
          {q.options.map((label, i) => (
            <li key={i} class={q.correct.includes(i) ? "correct" : ""}>
              <input
                value={label}
                maxLength={20}
                aria-label={`Label of spot ${i + 1}`}
                onInput={(e) => onChange({ ...q, options: q.options.map((o, j) => (j === i ? e.currentTarget.value : o)) })}
              />
              <label class="pin-answer">
                <input type="radio" name={`correct-${q.id}`} checked={q.correct.includes(i)} onChange={() => setAnswer(i)} />
                Answer
              </label>
              <button class="pin-remove" title="Remove spot" aria-label={`Remove spot ${label}`} onClick={() => onRemove(i)}>
                ×
              </button>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

render(<App />, document.getElementById("app")!);

function TexPreview({ q }: { q: EditableQuestion }) {
  const parts = [q.text, ...(q.type === "pin" ? [] : q.options)];
  if (!parts.some((t) => t.includes("$"))) return null;
  return (
    <div class="tex-preview">
      <div class="tex-preview-q">
        <Tex text={q.text} />
      </div>
      {q.type !== "pin" && (
        <ol>
          {q.options.map((o, i) => (
            <li key={i}>
              <Tex text={o} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

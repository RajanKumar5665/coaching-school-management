# AI Question Module

## Purpose

The AI question generator (Phase 9). Someone uploads a PDF and the server sends it to the Claude API (`src/integrations/ai/claude.integration.js`, plain `fetch`, structured JSON output). Each drafted question is checked with the question bank's rules (`buildQuestion`), and invalid ones are dropped. Results are stored in `edu.ai_question_generations` (tenant migration `0018`). Needs the `ai_questions` module.

## Two uses

### Question bank (staff)

Staff with `academic:create_exams` (plus the examinations module) use `/api/v1/institute/exams/ai-questions`.

1. Upload a chapter PDF with a subject, number of questions (1–30), question types, difficulty and an optional focus.
2. Review the drafts.
3. Save chosen ones with `POST /:id/save`. Each saved draft goes through the bank's normal create path, all in one transaction, and the audit records the source `ai:<id>`.

Nothing reaches the question bank without that step, and a draft can be saved only once.

### Practice (students)

Students with `student:take_exams` use `/api/v1/student/practice`.

1. Upload their own notes and get an ungraded quiz of 3–20 questions.
2. Answer it; the answers are hidden until they submit.
3. Submit once. The server gives one mark per correct answer, takes nothing off for wrong ones, and then shows answers and explanations.

Practice scores never reach marks, results or the bank.

## Limits and cost

- The `ai_questions` module is **off by default**; the operator enables it per institute.
- **Usage caps:**
  - Bank drafts per institute per month: `AI_BANK_MONTHLY_LIMIT` (default 200).
  - Practice quizzes per student per day, India time: `AI_PRACTICE_DAILY_LIMIT` (default 5).
  - Calls running at that moment in this process also count. Over the limit: `429 AI_LIMIT_REACHED`, and the provider is not called.
- **What is stored:** only calls the provider answered. A refusal, a cut-off answer or an empty result is stored as `FAILED` with its tokens and counts towards the limit.
- **PDF limits:** PDF only (checked from the bytes), up to `AI_PDF_MAX_MB` (default 20 MB).

## Configuration (`backend/.env`)

| Setting                  | Meaning                                                    |
| ------------------------ | ---------------------------------------------------------- |
| `ANTHROPIC_API_KEY`      | Required; without it calls return `503 AI_NOT_CONFIGURED`. |
| `ANTHROPIC_MODEL`        | Default `claude-opus-5-5`.                                 |
| `AI_REQUEST_TIMEOUT_MS`  | Default 5 minutes.                                         |
| `ANTHROPIC_API_BASE_URL` | Only for tests (a local stand-in).                         |

## Errors

| Code                   | Status | Meaning                                             |
| ---------------------- | ------ | --------------------------------------------------- |
| `AI_NOT_CONFIGURED`    | 503    | No key, or the key was refused.                     |
| `AI_UNAVAILABLE`       | 503    | Network failure, timeout, overload, cut-off answer. |
| `AI_DOCUMENT_REJECTED` | 422    | The provider could not read the PDF.                |
| `AI_REFUSED`           | 422    | The model declined.                                 |
| `AI_NO_QUESTIONS`      | 422    | No valid questions came back.                       |

## Safety and storage

- **The PDF is data, not instructions:** the system prompt tells the model this, and the staff focus text is wrapped in `<focus>` tags.
- **Logs** never contain the key, the PDF or the answer.
- **What is kept:** the PDF is not stored, only its name, size and SHA-256.
- **Database guards (`ED001`):**
  - Rows cannot be deleted, and generated fields are fixed.
  - A practice quiz is submitted once.
  - Saved-to-bank indexes only grow.

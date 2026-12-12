# Voice Nest

Voice Nest is a local Flask app for structured speaking practice. Each new
practice session records video and audio at the same time, shows a live
transcript when browser speech recognition is available, and saves the two
recordings and transcript together.

## Run locally

Open this folder in VS Code. In its terminal, run:

```powershell
python -m venv .venv
.\.venv\Scripts\Activate.ps1
python -m pip install -r requirements.txt
python app.py
```

Open <http://localhost:5000> in Chrome or Edge and create an account. Allow
camera and microphone access when prompted. The recording APIs require a
secure page; localhost is treated as secure by current browsers. Use **Retry
session** to discard the current unsaved take, and **Analyse and save session**
to store it in your account.

The studio includes STAR (Situation, Task, Action, Result), PPF (Past, Present,
Future), and PREP (Point, Reason, Example, Point), plus random topic generation.
If browser speech recognition is unavailable or denied, record as usual and
type or import a `.txt` transcript. Browser speech recognition may use the
browser provider's online service; no paid API is used by this project.

## Data and privacy

Accounts, transcripts, scores and saved recordings are kept in the local
`voice.db` SQLite database. Video and audio uploads are limited to 25 MB each.
Only the signed-in account that owns a session can play or download its
recordings. Deleting recordings removes the media but keeps the transcript and
score in session history. Leaving the practice page stops camera and microphone
tracks. The `.secret` file is generated locally and must remain private.

This is a local academic prototype. Passwords are hashed, but email ownership
is not verified. Before public deployment, add CSRF protection, rate limits,
HTTPS, email verification, password reset and production-grade media storage.
Scores are heuristic text scores based on length, framework keywords and
fillers, not validated communication assessments. WPM uses transcript word
count and recording duration. Text sessions have no WPM. Dates use server
local time. Do not commit `voice.db` or `.secret`.

from contextlib import closing, contextmanager
from datetime import date
from io import BytesIO
import os
from pathlib import Path
import re
import secrets
import sqlite3
import uuid

from flask import Flask, jsonify, redirect, render_template, request, send_file, session
from werkzeug.security import check_password_hash, generate_password_hash


app = Flask(__name__)
root = Path(__file__).parent
key = root / ".secret"
if not key.exists():
    key.write_text(secrets.token_hex(32))

app.secret_key = os.environ.get("SECRET_KEY") or key.read_text()
app.config.update(
    SESSION_COOKIE_HTTPONLY=True,
    SESSION_COOKIE_SAMESITE="Lax",
    MAX_CONTENT_LENGTH=55 * 1024 * 1024,
    DATABASE=str(root / "voice.db"),
)

MAX_RECORDING_BYTES = 25 * 1024 * 1024
MAX_TRANSCRIPT_LENGTH = 100_000
ALLOWED_MEDIA_TYPES = {
    "video": {"video/webm", "video/mp4", "video/ogg"},
    "audio": {"audio/webm", "audio/mp4", "audio/ogg", "audio/wav", "audio/x-wav"},
}
ALLOWED_SIGNATURES = {
    "video/webm": (b"\x1aE\xdf\xa3",),
    "video/mp4": (b"ftyp",),
    "video/ogg": (b"OggS",),
    "audio/webm": (b"\x1aE\xdf\xa3",),
    "audio/mp4": (b"ftyp",),
    "audio/ogg": (b"OggS",),
    "audio/wav": (b"RIFF",),
    "audio/x-wav": (b"RIFF",),
}


def db():
    connection = sqlite3.connect(app.config["DATABASE"])
    connection.row_factory = sqlite3.Row
    return connection


@contextmanager
def database():
    connection = db()
    try:
        with connection:
            yield connection
    finally:
        connection.close()


def init_db():
    """Create the current schema and add new columns without discarding history."""
    with closing(db()) as connection:
        with connection:
            connection.executescript(
                """
                CREATE TABLE IF NOT EXISTS users (
                    id INTEGER PRIMARY KEY,
                    email TEXT UNIQUE,
                    password TEXT
                );
                CREATE TABLE IF NOT EXISTS practice (
                    id INTEGER PRIMARY KEY,
                    user_id INTEGER,
                    topic TEXT,
                    framework TEXT,
                    mode TEXT,
                    body TEXT,
                    score INTEGER,
                    wpm INTEGER,
                    day TEXT,
                    seconds INTEGER
                );
                """
            )
            existing_columns = {
                row["name"]
                for row in connection.execute("PRAGMA table_info(practice)")
            }
            new_columns = {
                "submission_id": "TEXT",
                "video": "BLOB",
                "audio": "BLOB",
                "video_type": "TEXT",
                "audio_type": "TEXT",
            }
            for name, column_type in new_columns.items():
                if name not in existing_columns:
                    connection.execute(
                        f"ALTER TABLE practice ADD COLUMN {name} {column_type}"
                    )
            connection.execute(
                """
                CREATE UNIQUE INDEX IF NOT EXISTS practice_submission_unique
                ON practice(user_id, submission_id)
                """
            )


init_db()


def score_response(body, framework):
    words = re.findall(r"\b[\w']+\b", body)
    cues = {
        "STAR": [
            "situation|when|context",
            "task|goal|responsib",
            "action|did|decided",
            "result|outcome|learned",
        ],
        "PPF": [
            "past|previous|used to",
            "present|now|currently",
            "future|will|plan",
        ],
        "PREP": [
            "point|believe|think",
            "because|reason",
            "example|instance",
            "therefore|conclusion|overall",
        ],
    }[framework]
    hits = sum(bool(re.search(cue, body, re.I)) for cue in cues)
    fillers = len(re.findall(r"\b(um|uh|erm)\b", body, re.I))
    score = max(
        0,
        min(
            100,
            round(
                45 * min(len(words) / 100, 1)
                + 45 * hits / len(cues)
                + 10 * max(0, 1 - fillers / max(len(words), 1) * 10)
            ),
        ),
    )
    return words, hits, fillers, score


def feedback_message(words, hits, fillers, framework):
    cue_count = {"STAR": 4, "PPF": 3, "PREP": 4}[framework]
    coverage = (
        "Good coverage of framework cues."
        if hits == cue_count
        else "Try making each framework step explicit."
    )
    filler_feedback = (
        "Reduce filler words." if fillers else "No um, uh or erm detected in the text."
    )
    return (
        f"You used {len(words)} words and {hits} of {cue_count} framework cue groups. "
        f"{coverage} {filler_feedback}"
    )


@app.errorhandler(413)
def request_too_large(_error):
    return jsonify(error="The upload is too large. Each recording must be 25 MB or less."), 413


@app.route("/")
def home():
    return render_template("index.html", user=session.get("email"))


@app.post("/auth")
def auth():
    email = request.form.get("email", "").strip().lower()
    password = request.form.get("password", "")
    mode = request.form.get("mode")
    if not re.fullmatch(r"[^@\s]+@[^@\s]+\.[^@\s]+", email) or len(password) < 8:
        return render_template(
            "index.html",
            error="Enter a valid email and a password of at least 8 characters.",
        )

    with database() as connection:
        if mode == "signup":
            try:
                connection.execute(
                    "INSERT INTO users(email, password) VALUES (?, ?)",
                    (email, generate_password_hash(password)),
                )
            except sqlite3.IntegrityError:
                return render_template(
                    "index.html", error="Account already exists. Please log in."
                )

        user = connection.execute(
            "SELECT * FROM users WHERE email = ?", (email,)
        ).fetchone()
        if not user or not check_password_hash(user["password"], password):
            return render_template(
                "index.html", error="Invalid email or password."
            )

    session.clear()
    session["uid"] = user["id"]
    session["email"] = email
    return redirect("/")


@app.post("/logout")
def logout():
    session.clear()
    return redirect("/")


@app.route("/api/sessions", methods=["GET", "POST"])
def sessions():
    user_id = session.get("uid")
    if not user_id:
        return jsonify(error="Login required"), 401

    if request.method == "GET":
        with database() as connection:
            rows = connection.execute(
                """
                SELECT id, topic, framework, mode, body, score, wpm, day, seconds,
                       video IS NOT NULL AS has_video,
                       audio IS NOT NULL AS has_audio
                FROM practice WHERE user_id = ? ORDER BY id DESC
                """,
                (user_id,),
            ).fetchall()
        return jsonify([dict(row) for row in rows])

    data = request.get_json() if request.is_json else request.form
    body = str(data.get("body", "")).strip()
    if not body:
        return jsonify(error="Enter or transcribe a response first."), 400
    if len(body) > MAX_TRANSCRIPT_LENGTH:
        return jsonify(error="Transcript must be 100,000 characters or fewer."), 400

    try:
        seconds = max(1, min(86_400, int(data.get("seconds", 1))))
    except (ValueError, TypeError):
        return jsonify(error="Invalid duration."), 400

    mode = data.get("mode")
    framework = data.get("framework")
    if mode not in ("Text", "Audio", "Video", "Video + Audio"):
        return jsonify(error="Invalid practice mode."), 400
    if framework not in ("STAR", "PPF", "PREP"):
        return jsonify(error="Invalid communication framework."), 400

    media = {}
    for kind in ("video", "audio"):
        uploaded = request.files.get(kind)
        if uploaded is None or not uploaded.filename:
            continue
        content = uploaded.stream.read(MAX_RECORDING_BYTES + 1)
        if not content:
            return jsonify(error=f"The {kind} recording is empty."), 400
        if len(content) > MAX_RECORDING_BYTES:
            return jsonify(error=f"The {kind} recording exceeds the 25 MB limit."), 413

        media_type = uploaded.mimetype.lower().split(";", 1)[0].strip()
        if media_type not in ALLOWED_MEDIA_TYPES[kind]:
            return jsonify(error=f"Unsupported {kind} recording format."), 400
        signatures = ALLOWED_SIGNATURES[media_type]
        signature_matches = (
            any(content.startswith(signature) for signature in signatures)
            if media_type in ("video/webm", "audio/webm", "video/ogg", "audio/ogg",
                              "audio/wav", "audio/x-wav")
            else content[4:8] == b"ftyp"
        )
        if not signature_matches:
            return jsonify(error=f"The uploaded {kind} file is not a valid recording."), 400
        media[kind] = (content, media_type)

    if mode == "Video + Audio" and set(media) != {"video", "audio"}:
        return jsonify(error="Both video and audio recordings are required."), 400

    topic = str(data.get("topic", ""))[:500]
    words, hits, fillers, score = score_response(body, framework)
    wpm = round(len(words) * 60 / seconds) if mode != "Text" else None
    supplied_id = str(data.get("submission_id", ""))[:64]
    submission_id = supplied_id or str(uuid.uuid4())

    with database() as connection:
        existing = connection.execute(
            """
            SELECT id, score, wpm FROM practice
            WHERE user_id = ? AND submission_id = ?
            """,
            (user_id, submission_id),
        ).fetchone()
        if existing:
            return jsonify(
                id=existing["id"],
                score=existing["score"],
                wpm=existing["wpm"],
                feedback="This session has already been saved.",
                duplicate=True,
            )

        values = {
            "video": media.get("video"),
            "audio": media.get("audio"),
        }
        try:
            cursor = connection.execute(
                """
                INSERT INTO practice
                    (user_id, topic, framework, mode, body, score, wpm, day, seconds,
                     submission_id, video, audio, video_type, audio_type)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    user_id,
                    topic,
                    framework,
                    mode,
                    body,
                    score,
                    wpm,
                    date.today().isoformat(),
                    seconds,
                    submission_id,
                    sqlite3.Binary(values["video"][0]) if values["video"] else None,
                    sqlite3.Binary(values["audio"][0]) if values["audio"] else None,
                    values["video"][1] if values["video"] else None,
                    values["audio"][1] if values["audio"] else None,
                ),
            )
        except sqlite3.IntegrityError:
            existing = connection.execute(
                """
                SELECT id, score, wpm FROM practice
                WHERE user_id = ? AND submission_id = ?
                """,
                (user_id, submission_id),
            ).fetchone()
            if not existing:
                raise
            return jsonify(
                id=existing["id"],
                score=existing["score"],
                wpm=existing["wpm"],
                feedback="This session has already been saved.",
                duplicate=True,
            )

    return jsonify(
        id=cursor.lastrowid,
        score=score,
        wpm=wpm,
        feedback=feedback_message(words, hits, fillers, framework),
        duplicate=False,
    )


@app.get("/api/sessions/<int:session_id>/media/<kind>")
def session_media(session_id, kind):
    user_id = session.get("uid")
    if not user_id:
        return jsonify(error="Login required"), 401
    if kind not in ("video", "audio"):
        return jsonify(error="Unknown recording type."), 404

    with database() as connection:
        row = connection.execute(
            f"SELECT {kind}, {kind}_type FROM practice WHERE id = ? AND user_id = ?",
            (session_id, user_id),
        ).fetchone()
    if not row or not row[kind]:
        return jsonify(error="Recording not found."), 404

    response = send_file(
        BytesIO(row[kind]),
        mimetype=row[f"{kind}_type"],
        as_attachment=request.args.get("download") == "1",
        download_name=f"voice-nest-{session_id}.{row[f'{kind}_type'].split('/')[-1]}",
        max_age=0,
    )
    response.headers["Cache-Control"] = "private, no-store"
    response.headers["X-Content-Type-Options"] = "nosniff"
    return response


@app.delete("/api/sessions/<int:session_id>/media")
def delete_session_media(session_id):
    user_id = session.get("uid")
    if not user_id:
        return jsonify(error="Login required"), 401

    with database() as connection:
        cursor = connection.execute(
            """
            UPDATE practice
            SET video = NULL, audio = NULL, video_type = NULL, audio_type = NULL
            WHERE id = ? AND user_id = ? AND (video IS NOT NULL OR audio IS NOT NULL)
            """,
            (session_id, user_id),
        )
        if cursor.rowcount == 0:
            return jsonify(error="No saved recordings found for this session."), 404
    return jsonify(deleted=True)


if __name__ == "__main__":
    app.run(port=5000)

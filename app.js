const $ = (id) => document.getElementById(id);

document.querySelectorAll("[data-auth]").forEach((button) => {
  button.onclick = () => {
    $("authMode").value = button.dataset.auth;
    $("authTitle").textContent =
      button.dataset.auth === "signup" ? "Create your account" : "Welcome back";
    $("auth").showModal();
  };
});
if ($("close")) $("close").onclick = () => $("auth").close();

if ($("workspace")) {
  const topics = {
    STAR: [
      "Describe a time you solved a difficult problem.",
      "Tell us about a successful team project.",
      "Describe a time you handled a setback.",
    ],
    PPF: [
      "How has technology changed your life?",
      "Describe your learning journey.",
      "How has your confidence evolved?",
    ],
    PREP: [
      "Should students learn public speaking?",
      "Is remote work beneficial?",
      "Why is listening important?",
    ],
  };
  const guides = {
    STAR: "Situation: set the scene · Task: explain your responsibility · Action: describe what you did · Result: share the outcome",
    PPF: "Past: reflect on what came before · Present: explain where you are now · Future: describe your next steps",
    PREP: "Point: state your view · Reason: explain why · Example: make it concrete · Point: restate your conclusion",
  };

  let stream = null;
  let videoRecorder = null;
  let audioRecorder = null;
  let videoChunks = [];
  let audioChunks = [];
  let recordings = { video: null, audio: null };
  let objectUrls = [];
  let recognition = null;
  let audioContext = null;
  let analyser = null;
  let animationFrame = null;
  let tick = null;
  let startedAt = 0;
  let seconds = 0;
  let captureActive = false;
  let busy = false;
  let submitted = false;
  let cancelledStartup = false;
  let pendingRecorders = 0;
  let finalTranscript = "";
  let userEditedTranscript = false;
  let submissionId = newSubmissionId();

  function newSubmissionId() {
    if (window.crypto && window.crypto.randomUUID) return window.crypto.randomUUID();
    return `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  }

  function chooseTopic() {
    const framework = $("framework").value;
    $("guide").textContent = guides[framework];
    const choices = topics[framework].filter(
      (item) => item !== $("topic").textContent,
    );
    $("topic").textContent = choices[Math.floor(Math.random() * choices.length)];
  }

  function setStatus(message) {
    $("statStatus").textContent = message;
  }

  function wordCount(text) {
    return (text.match(/\b[\w']+\b/g) || []).length;
  }

  function updateStatistics() {
    const text = $("body").value;
    const words = wordCount(text);
    const fillers = (text.match(/\b(um|uh|erm)\b/gi) || []).length;
    const elapsed = captureActive
      ? Math.floor((Date.now() - startedAt) / 1000)
      : seconds;

    $("statDuration").textContent = `${String(Math.floor(elapsed / 60)).padStart(2, "0")}:${String(elapsed % 60).padStart(2, "0")}`;
    $("statWords").textContent = words;
    $("statWpm").textContent = elapsed ? Math.round((words * 60) / elapsed) : 0;
    $("statFillers").textContent = fillers;
  }

  function updateButtons() {
    $("start").disabled = captureActive || busy || Boolean(recordings.video && !submitted);
    $("stop").disabled = !captureActive || busy;
    $("cameraToggle").disabled = !stream || busy;
    $("micToggle").disabled = !stream || busy;
    $("retry").disabled = captureActive || busy;
    $("save").disabled =
      captureActive || busy || submitted || !recordings.video || !recordings.audio;
    $("framework").disabled = captureActive || busy;
    $("random").disabled = captureActive || busy;
  }

  function setCameraState(enabled) {
    $("cameraToggle").textContent = enabled ? "Camera off" : "Camera on";
    $("cameraState").textContent = enabled ? "Camera on" : "Camera off";
    $("preview").hidden = !enabled;
    $("previewPlaceholder").hidden = enabled;
  }

  function setMicrophoneState(enabled) {
    $("micToggle").textContent = enabled ? "Mute microphone" : "Unmute microphone";
    $("micState").textContent = enabled ? "Microphone on" : "Microphone muted";
  }

  function mimeTypeFor(kind) {
    if (!window.MediaRecorder || !MediaRecorder.isTypeSupported) return "";
    const choices =
      kind === "video"
        ? ["video/webm;codecs=vp9,opus", "video/webm;codecs=vp8,opus", "video/webm", "video/mp4"]
        : ["audio/webm;codecs=opus", "audio/ogg;codecs=opus", "audio/webm", "audio/mp4"];
    return choices.find((type) => MediaRecorder.isTypeSupported(type)) || "";
  }

  function makeRecorder(mediaStream, kind) {
    const mimeType = mimeTypeFor(kind);
    const recorder = mimeType
      ? new MediaRecorder(mediaStream, { mimeType })
      : new MediaRecorder(mediaStream);
    const chunks = [];
    recorder.ondataavailable = (event) => {
      if (event.data && event.data.size) chunks.push(event.data);
    };
    recorder.onstop = () => {
      if (cancelledStartup) return;
      const type = recorder.mimeType || (chunks[0] && chunks[0].type) || "";
      recordings[kind] = new Blob(chunks, { type });
      pendingRecorders -= 1;
      if (pendingRecorders === 0) finishRecording();
    };
    recorder.onerror = () => {
      setStatus(`The ${kind} recording stopped unexpectedly. Retry the session.`);
    };
    return { recorder, chunks };
  }

  function createSpeechRecognition() {
    const SpeechRecognition =
      window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SpeechRecognition) {
      $("speechState").textContent = "Type your response";
      setStatus("Speech recognition is not available. You can type or import a transcript.");
      return;
    }

    try {
      recognition = new SpeechRecognition();
      recognition.continuous = true;
      recognition.interimResults = true;
      recognition.lang = navigator.language || "en-US";
      finalTranscript = $("body").value.trim();
      userEditedTranscript = false;
      recognition.onresult = (event) => {
        let interim = "";
        for (let index = event.resultIndex; index < event.results.length; index += 1) {
          const result = event.results[index];
          if (result.isFinal) {
            finalTranscript = `${finalTranscript} ${result[0].transcript}`.trim();
          } else {
            interim += result[0].transcript;
          }
        }
        if (!userEditedTranscript) {
          $("body").value = `${finalTranscript} ${interim}`.trim();
          updateStatistics();
        }
      };
      recognition.onerror = (event) => {
        if (event.error === "not-allowed" || event.error === "service-not-allowed") {
          $("speechState").textContent = "Type your response";
          setStatus("Speech recognition permission was denied. Recording can continue; type your transcript.");
        } else if (event.error !== "no-speech") {
          $("speechState").textContent = "Transcription unavailable";
          setStatus("Speech recognition stopped. Your video and audio recording can continue.");
        }
      };
      recognition.onend = () => {
        if (captureActive && recognition) {
          try {
            recognition.start();
          } catch (_error) {
            $("speechState").textContent = "Type your response";
          }
        }
      };
      recognition.start();
      $("speechState").textContent = "Listening";
    } catch (_error) {
      recognition = null;
      $("speechState").textContent = "Type your response";
      setStatus("Could not start speech recognition. You can type or import a transcript.");
    }
  }

  function drawWaveform() {
    const canvas = $("waveform");
    const context = canvas.getContext("2d");
    if (!context || !analyser) return;

    const ratio = window.devicePixelRatio || 1;
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) {
      animationFrame = requestAnimationFrame(drawWaveform);
      return;
    }
    if (canvas.width !== width * ratio || canvas.height !== height * ratio) {
      canvas.width = width * ratio;
      canvas.height = height * ratio;
    }
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    const values = new Uint8Array(analyser.fftSize);
    analyser.getByteTimeDomainData(values);
    context.clearRect(0, 0, width, height);
    context.lineWidth = 2;
    context.strokeStyle = "#9475f1";
    context.beginPath();
    const step = width / values.length;
    for (let index = 0; index < values.length; index += 1) {
      const x = index * step;
      const y = (values[index] / 255) * height;
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.stroke();
    animationFrame = requestAnimationFrame(drawWaveform);
  }

  async function startWaveform() {
    const AudioContext = window.AudioContext || window.webkitAudioContext;
    if (!AudioContext) return;
    try {
      audioContext = new AudioContext();
      await audioContext.resume();
      const source = audioContext.createMediaStreamSource(stream);
      analyser = audioContext.createAnalyser();
      analyser.fftSize = 1024;
      source.connect(analyser);
      drawWaveform();
    } catch (_error) {
      setStatus("Audio visualisation is unavailable in this browser.");
    }
  }

  function recordingFileName(kind, blob) {
    const extension = blob.type.includes("mp4")
      ? "mp4"
      : blob.type.includes("ogg")
        ? "ogg"
        : "webm";
    return `voice-nest-${kind}.${extension}`;
  }

  function showPlayback() {
    objectUrls.forEach((url) => URL.revokeObjectURL(url));
    objectUrls = [];
    const videoUrl = URL.createObjectURL(recordings.video);
    const audioUrl = URL.createObjectURL(recordings.audio);
    objectUrls.push(videoUrl, audioUrl);

    $("video").src = videoUrl;
    $("video").hidden = false;
    $("audio").src = audioUrl;
    $("audio").hidden = false;
    $("downloadVideo").href = videoUrl;
    $("downloadVideo").download = recordingFileName("video", recordings.video);
    $("downloadVideo").hidden = false;
    $("downloadAudio").href = audioUrl;
    $("downloadAudio").download = recordingFileName("audio", recordings.audio);
    $("downloadAudio").hidden = false;
    $("playback").hidden = false;
  }

  function finishRecording() {
    busy = false;
    $("speechState").textContent = $("body").value.trim()
      ? "Transcript ready to edit"
      : "Type your response";
    setStatus("Recording stopped. Review your transcript, then analyse and save.");
    showPlayback();
    updateStatistics();
    updateButtons();
  }

  async function startRecording() {
    if (busy || captureActive) return;
    if (recordings.video && submitted) resetSession(true);
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setStatus("This browser cannot access a camera and microphone. Try a current browser on localhost or HTTPS.");
      return;
    }
    if (!window.MediaRecorder) {
      setStatus("Media recording is not supported by this browser.");
      return;
    }

    busy = true;
    cancelledStartup = false;
    updateButtons();
    setStatus("Requesting camera and microphone permission…");
    try {
      if (!stream || stream.getTracks().every((track) => track.readyState === "ended")) {
        stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      }

      const videoTrack = stream.getVideoTracks()[0];
      const audioTrack = stream.getAudioTracks()[0];
      if (!videoTrack || !audioTrack) {
        throw new Error("A camera and microphone are both required.");
      }
      videoTrack.enabled = true;
      audioTrack.enabled = true;
      $("preview").srcObject = stream;
      setCameraState(true);
      setMicrophoneState(true);
      await $("preview").play().catch(() => {});

      const audioOnlyStream = new MediaStream([audioTrack]);
      const videoSetup = makeRecorder(stream, "video");
      const audioSetup = makeRecorder(audioOnlyStream, "audio");
      videoRecorder = videoSetup.recorder;
      audioRecorder = audioSetup.recorder;
      videoChunks = videoSetup.chunks;
      audioChunks = audioSetup.chunks;

      videoRecorder.start(250);
      try {
        audioRecorder.start(250);
      } catch (error) {
        cancelledStartup = true;
        if (videoRecorder.state !== "inactive") videoRecorder.stop();
        throw error;
      }

      seconds = 0;
      startedAt = Date.now();
      captureActive = true;
      busy = false;
      submitted = false;
      pendingRecorders = 2;
      recordings = { video: null, audio: null };
      $("feedback").textContent = "";
      $("speechState").textContent = "Starting transcription…";
      setStatus("Recording video, audio and transcript.");
      updateStatistics();
      updateButtons();
      tick = window.setInterval(updateStatistics, 250);
      createSpeechRecognition();
      startWaveform();
    } catch (error) {
      if (stream) stream.getTracks().forEach((track) => track.stop());
      stream = null;
      captureActive = false;
      busy = false;
      $("preview").srcObject = null;
      setCameraState(false);
      setMicrophoneState(false);
      $("speechState").textContent = "Waiting for recording";
      const message =
        error.name === "NotAllowedError" || error.name === "PermissionDeniedError"
          ? "Camera or microphone permission was denied. Allow both permissions and retry."
          : error.name === "NotFoundError"
            ? "No camera or microphone was found."
            : `Could not start recording: ${error.message}`;
      setStatus(message);
      updateButtons();
    }
  }

  function stopRecording() {
    if (!captureActive || busy) return;
    captureActive = false;
    busy = true;
    clearInterval(tick);
    seconds = Math.max(1, Math.round((Date.now() - startedAt) / 1000));
    if (recognition) {
      const activeRecognition = recognition;
      recognition = null;
      activeRecognition.onend = null;
      activeRecognition.stop();
    }
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = null;
    if (audioContext) {
      audioContext.close().catch(() => {});
      audioContext = null;
      analyser = null;
    }
    pendingRecorders = 0;
    [videoRecorder, audioRecorder].forEach((recorder) => {
      if (recorder && recorder.state !== "inactive") pendingRecorders += 1;
    });
    updateStatistics();
    setStatus("Finishing your recordings…");
    updateButtons();
    if (videoRecorder && videoRecorder.state !== "inactive") videoRecorder.stop();
    if (audioRecorder && audioRecorder.state !== "inactive") audioRecorder.stop();
    if (!pendingRecorders) finishRecording();
  }

  function resetSession(clearTranscript = true) {
    if (captureActive || busy) return;
    objectUrls.forEach((url) => URL.revokeObjectURL(url));
    objectUrls = [];
    recordings = { video: null, audio: null };
    videoRecorder = null;
    audioRecorder = null;
    seconds = 0;
    submitted = false;
    submissionId = newSubmissionId();
    if (clearTranscript) {
      $("body").value = "";
      userEditedTranscript = false;
      finalTranscript = "";
    }
    $("video").pause();
    $("audio").pause();
    $("video").removeAttribute("src");
    $("audio").removeAttribute("src");
    $("video").load();
    $("audio").load();
    $("video").hidden = true;
    $("audio").hidden = true;
    $("playback").hidden = true;
    $("downloadVideo").hidden = true;
    $("downloadAudio").hidden = true;
    $("feedback").textContent = "";
    $("file").value = "";
    setStatus("Ready for a new session.");
    updateStatistics();
    updateButtons();
    if (clearTranscript) chooseTopic();
  }

  function releaseMedia() {
    if (stream) {
      stream.getTracks().forEach((track) => track.stop());
      stream = null;
    }
    $("preview").srcObject = null;
    setCameraState(false);
    setMicrophoneState(false);
    if (animationFrame) cancelAnimationFrame(animationFrame);
    animationFrame = null;
    if (audioContext) {
      audioContext.close().catch(() => {});
      audioContext = null;
      analyser = null;
    }
    updateButtons();
  }

  function show(viewId) {
    if (captureActive || busy) {
      setStatus("Stop the recording before leaving the practice studio.");
      return;
    }
    if (viewId !== "practice") releaseMedia();
    document.querySelectorAll(".view").forEach((view) => {
      view.hidden = view.id !== viewId;
    });
    if (viewId !== "practice") loadSessions();
  }

  function node(tag, text, className) {
    const element = document.createElement(tag);
    element.textContent = text;
    if (className) element.className = className;
    return element;
  }

  function makeHistoryCard(item) {
    const card = document.createElement("article");
    card.className = "history-card";
    card.append(
      node("small", `${item.day} · ${item.framework} · ${item.mode}`),
      node("h2", item.topic || "Practice session"),
      node(
        "p",
        `Score ${item.score}/100${item.wpm === null ? "" : ` · ${item.wpm} WPM`}`,
      ),
      node("p", item.body),
    );

    if (item.has_video || item.has_audio) {
      const mediaArea = document.createElement("div");
      mediaArea.className = "history-media";
      if (item.has_video) {
        const video = document.createElement("video");
        video.controls = true;
        video.playsInline = true;
        video.src = `/api/sessions/${item.id}/media/video`;
        mediaArea.append(video);
        const videoDownload = document.createElement("a");
        videoDownload.href = `/api/sessions/${item.id}/media/video?download=1`;
        videoDownload.textContent = "Download video";
        mediaArea.append(videoDownload);
      }
      if (item.has_audio) {
        const audio = document.createElement("audio");
        audio.controls = true;
        audio.src = `/api/sessions/${item.id}/media/audio`;
        mediaArea.append(audio);
        const audioDownload = document.createElement("a");
        audioDownload.href = `/api/sessions/${item.id}/media/audio?download=1`;
        audioDownload.textContent = "Download audio";
        mediaArea.append(audioDownload);
      }
      const transcript = document.createElement("a");
      transcript.href = URL.createObjectURL(new Blob([item.body], { type: "text/plain" }));
      transcript.download = "voice-nest-transcript.txt";
      transcript.textContent = "Download transcript";
      mediaArea.append(transcript);
      const removeButton = node("button", "Delete saved recordings");
      removeButton.type = "button";
      removeButton.onclick = async () => {
        if (!window.confirm("Delete the saved video and audio for this session? The transcript and score will remain.")) return;
        try {
          const response = await fetch(`/api/sessions/${item.id}/media`, {
            method: "DELETE",
          });
          const result = await response.json();
          if (!response.ok) throw new Error(result.error || "Could not delete recordings.");
          await loadSessions();
        } catch (error) {
          window.alert(error.message);
        }
      };
      mediaArea.append(removeButton);
      card.append(mediaArea);
    }
    return card;
  }

  async function loadSessions() {
    try {
      const response = await fetch("/api/sessions");
      if (!response.ok) throw new Error("Could not load sessions.");
      const sessions = await response.json();
      const scores = sessions.map((item) => item.score);
      const average = (values) =>
        values.length
          ? Math.round(values.reduce((sum, value) => sum + value, 0) / values.length)
          : "—";
      const days = new Set(sessions.map((item) => item.day));
      const day = new Date();
      const formatDay = (value) =>
        `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, "0")}-${String(value.getDate()).padStart(2, "0")}`;
      let streak = 0;
      if (!days.has(formatDay(day))) day.setDate(day.getDate() - 1);
      while (days.has(formatDay(day))) {
        streak += 1;
        day.setDate(day.getDate() - 1);
      }
      const change =
        sessions.length > 1 ? sessions[0].score - sessions[1].score : null;
      const metrics = [
        ["Total sessions", sessions.length],
        ["Average score", average(scores)],
        ["Best score", scores.length ? Math.max(...scores) : "—"],
        ["Day streak", streak],
        [
          "Average WPM",
          average(
            sessions
              .map((item) => item.wpm)
              .filter((value) => value !== null),
          ),
        ],
        [
          "Score change",
          change === null ? "—" : `${change > 0 ? "+" : ""}${change}`,
        ],
      ];
      $("metrics").replaceChildren();
      metrics.forEach(([label, value]) => {
        const card = node("article", "", "metric");
        card.append(node("small", label), node("strong", String(value)));
        $("metrics").append(card);
      });

      $("chart").replaceChildren();
      if (!sessions.length) {
        $("chart").append(node("p", "Complete your first session to see your progress."));
      }
      sessions.slice(0, 10).reverse().forEach((item) => {
        const bar = node("div", "", "bar");
        const indicator = node("i", "");
        indicator.style.height = `${item.score * 1.3}px`;
        bar.append(node("span", String(item.score)), indicator, node("span", item.day.slice(5)));
        $("chart").append(bar);
      });

      $("historyList").replaceChildren();
      if (!sessions.length) $("historyList").append(node("p", "No sessions yet."));
      sessions.forEach((item) => $("historyList").append(makeHistoryCard(item)));
    } catch (_error) {
      $("metrics").textContent = "Could not load sessions. Refresh to retry.";
      $("historyList").textContent = "Could not load session history.";
    }
  }

  async function saveSession() {
    if (busy || captureActive || submitted) return;
    if (!recordings.video || !recordings.audio) {
      $("feedback").textContent = "Record and stop a session before saving.";
      return;
    }
    if (!recordings.video.size || !recordings.audio.size) {
      $("feedback").textContent = "The recording is empty. Retry and record again.";
      return;
    }
    if (!$("body").value.trim()) {
      $("feedback").textContent = "Enter or transcribe a response before saving.";
      $("body").focus();
      return;
    }

    busy = true;
    updateButtons();
    $("feedback").textContent = "Analysing and saving your session…";
    const form = new FormData();
    form.append("body", $("body").value);
    form.append("topic", $("topic").textContent);
    form.append("framework", $("framework").value);
    form.append("mode", "Video + Audio");
    form.append("seconds", String(seconds || 1));
    form.append("submission_id", submissionId);
    form.append("video", recordings.video, recordingFileName("video", recordings.video));
    form.append("audio", recordings.audio, recordingFileName("audio", recordings.audio));

    try {
      const response = await fetch("/api/sessions", { method: "POST", body: form });
      const result = await response.json();
      if (!response.ok) throw new Error(result.error || "Could not save your session.");
      submitted = true;
      busy = false;
      $("feedback").textContent = `Score: ${result.score}/100 · ${result.wpm} WPM. ${result.feedback}`;
      updateButtons();
    } catch (error) {
      $("feedback").textContent = error.message;
      busy = false;
      updateButtons();
    }
  }

  $("random").onclick = chooseTopic;
  $("framework").onchange = chooseTopic;
  $("start").onclick = startRecording;
  $("stop").onclick = stopRecording;
  $("retry").onclick = () => {
    releaseMedia();
    resetSession();
    setStatus("Session cleared. Start a new recording when ready.");
  };
  $("cameraToggle").onclick = () => {
    const track = stream && stream.getVideoTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setCameraState(track.enabled);
  };
  $("micToggle").onclick = () => {
    const track = stream && stream.getAudioTracks()[0];
    if (!track) return;
    track.enabled = !track.enabled;
    setMicrophoneState(track.enabled);
  };
  $("body").addEventListener("input", () => {
    userEditedTranscript = true;
    updateStatistics();
  });
  $("save").onclick = saveSession;
  $("file").onchange = async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    if (file.size > 500_000) {
      setStatus("Transcript file too large (500 KB limit).");
      event.target.value = "";
      return;
    }
    if (!file.type.startsWith("text/") && !file.name.toLowerCase().endsWith(".txt")) {
      setStatus("Choose a plain text .txt file.");
      event.target.value = "";
      return;
    }
    $("body").value = await file.text();
    userEditedTranscript = true;
    updateStatistics();
    setStatus("Transcript imported. Review it before saving.");
  };
  $("transcriptDownload").onclick = (event) => {
    event.preventDefault();
    const url = URL.createObjectURL(
      new Blob([$("body").value], { type: "text/plain;charset=utf-8" }),
    );
    const link = document.createElement("a");
    link.href = url;
    link.download = "voice-nest-transcript.txt";
    link.click();
    URL.revokeObjectURL(url);
  };

  document.querySelectorAll("[data-view]").forEach((button) => {
    button.onclick = () => show(button.dataset.view);
  });

  chooseTopic();
  updateStatistics();
  updateButtons();
  loadSessions();
  window.addEventListener("beforeunload", releaseMedia);
}

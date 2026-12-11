import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  AlertCircle,
  AlertTriangle,
  Archive,
  ArrowRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ClipboardCheck,
  Code2,
  Cpu,
  Download,
  FileCode2,
  FileText,
  FlaskConical,
  FolderOpen,
  History,
  KeyRound,
  Layers,
  Loader2,
  Play,
  ShieldCheck,
  Sparkles,
  Trash2,
  UploadCloud,
} from "lucide-react";

// Sequential pipeline stages displayed in the live Agent Activity Timeline
const PIPELINE_STEPS = [
  {
    id: "extract",
    label: "1. Read Project ZIP",
    desc: "Extracts readable source files and filters out binary/build folders.",
    icon: Archive,
  },
  {
    id: "requirements",
    label: "2. Requirements Agent",
    desc: "Checks implemented features against project goals (Weight: 30%).",
    icon: ClipboardCheck,
  },
  {
    id: "code_quality",
    label: "3. Code Quality Agent",
    desc: "Reviews structure, readability, error handling, and bugs (Weight: 30%).",
    icon: Code2,
  },
  {
    id: "testing",
    label: "4. Testing Agent",
    desc: "Inspects available test files, assertions, and missing coverage (Weight: 20%).",
    icon: FlaskConical,
  },
  {
    id: "documentation",
    label: "5. Documentation Agent",
    desc: "Reviews README, setup instructions, and code comments (Weight: 20%).",
    icon: BookOpen,
  },
  {
    id: "final",
    label: "6. Final Evaluator Agent",
    desc: "Combines all 4 reports and explains the Python-calculated score.",
    icon: Sparkles,
  },
];

// Quick preset requirement templates for faster student demos
const REQUIREMENT_PRESETS = [
  {
    title: "REST API Backend",
    text: "Build a REST API service with CRUD endpoints, input validation, clear HTTP error responses, unit tests, and setup documentation in README.md.",
  },
  {
    title: "Full-Stack Web App",
    text: "Implement a responsive frontend dashboard connected to backend REST endpoints with clean state management, error handling, tests, and clear installation steps.",
  },
  {
    title: "Python CLI / Utility",
    text: "Create a modular Python tool with clean functions, edge-case validation, automated pytest unit tests, and usage examples in README.md.",
  },
];

// Metadata for the 4 specialist agents (used for charts, cards, and tabs)
const AGENT_META = [
  { key: "requirements", label: "Requirements", weight: "30%", color: "#8b5cf6", icon: ClipboardCheck },
  { key: "code_quality", label: "Code Quality", weight: "30%", color: "#3b82f6", icon: Code2 },
  { key: "testing", label: "Testing", weight: "20%", color: "#06b6d4", icon: FlaskConical },
  { key: "documentation", label: "Documentation", weight: "20%", color: "#10b981", icon: BookOpen },
];

// Helper: pick accent color based on 0-100 score
function getScoreColor(score) {
  if (score >= 85) return "#10b981";
  if (score >= 70) return "#3b82f6";
  if (score >= 50) return "#f59e0b";
  return "#f43f5e";
}

// Helper: format byte sizes cleanly
function formatBytes(bytes) {
  if (!bytes) return "0 B";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

// Helper: priority pill CSS class
function getPriorityBadgeClass(priority) {
  const p = String(priority || "").toLowerCase();
  if (p === "high") return "badge badge-rose";
  if (p === "low") return "badge badge-blue";
  return "badge badge-amber";
}

export default function App() {
  // Page navigation state: "evaluate" | "results" | "history" | "architecture"
  const [activePage, setActivePage] = useState("evaluate");

  // Backend health and environment key check
  const [health, setHealth] = useState({
    connected: false,
    hasEnvKey: false,
    model: "gemini-2.5-flash",
  });

  // Upload & form states
  const [selectedFile, setSelectedFile] = useState(null);
  const [isDragging, setIsDragging] = useState(false);
  const [requirementsText, setRequirementsText] = useState("");
  const [apiKeyInput, setApiKeyInput] = useState("");
  const [showKeyField, setShowKeyField] = useState(false);

  // Evaluation execution & live timeline polling states
  const [isEvaluating, setIsEvaluating] = useState(false);
  const [pipelineStatus, setPipelineStatus] = useState({
    current_step: "idle",
    message: "Upload a project ZIP to begin the 5-agent review.",
    completed_steps: [],
  });
  const [elapsedSeconds, setElapsedSeconds] = useState(0);
  const [errorMessage, setErrorMessage] = useState("");

  // Results & History states
  const [currentResult, setCurrentResult] = useState(null);
  const [historyList, setHistoryList] = useState([]);
  const [activeAgentTab, setActiveAgentTab] = useState("requirements");
  const [showFilesInspector, setShowFilesInspector] = useState(false);
  const [isDownloadingPdf, setIsDownloadingPdf] = useState(false);

  const fileInputRef = useRef(null);

  // Check backend health and load any existing session history on mount
  useEffect(() => {
    checkBackendHealth();
    fetchHistory();
  }, []);

  // Poll /api/status while evaluation is running so the timeline updates in real time
  useEffect(() => {
    if (!isEvaluating) return undefined;

    const timerInterval = setInterval(() => {
      setElapsedSeconds((prev) => prev + 1);
    }, 1000);

    const statusInterval = setInterval(async () => {
      try {
        const res = await fetch("/api/status");
        if (res.ok) {
          const data = await res.json();
          setPipelineStatus(data);
        }
      } catch {
        // Ignore temporary polling error while request is active
      }
    }, 700);

    return () => {
      clearInterval(timerInterval);
      clearInterval(statusInterval);
    };
  }, [isEvaluating]);

  async function checkBackendHealth() {
    try {
      const res = await fetch("/api/health");
      if (!res.ok) throw new Error("Backend offline");
      const data = await res.json();
      setHealth({
        connected: true,
        hasEnvKey: Boolean(data.has_env_api_key),
        model: data.model || "gemini-2.5-flash",
      });
      if (!data.has_env_api_key) {
        setShowKeyField(true);
      }
    } catch {
      setHealth({ connected: false, hasEnvKey: false, model: "gemini-2.5-flash" });
    }
  }

  async function fetchHistory() {
    try {
      const res = await fetch("/api/evaluations");
      if (res.ok) {
        const data = await res.json();
        setHistoryList(data.evaluations || []);
      }
    } catch {
      // Backend might not be started yet
    }
  }

  function handleFileSelected(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".zip")) {
      setErrorMessage("Please select a valid .zip archive containing your project.");
      return;
    }
    setErrorMessage("");
    setSelectedFile(file);
  }

  // Fetch the built-in sample project ZIP from FastAPI for instant viva demos
  async function handleLoadSampleZip() {
    setErrorMessage("");
    try {
      const res = await fetch("/api/sample-zip");
      if (!res.ok) throw new Error("Could not fetch sample project ZIP.");
      const blob = await res.blob();
      const sampleFile = new File([blob], "taskpulse-sample.zip", { type: "application/zip" });
      setSelectedFile(sampleFile);
      if (!requirementsText.trim()) {
        setRequirementsText(
          "Build a TaskPulse REST API in FastAPI with endpoints to list tasks, create tasks with title validation, mark tasks complete, unit tests, and README setup instructions."
        );
      }
    } catch (err) {
      setErrorMessage(err.message || "Failed to load sample ZIP. Ensure FastAPI backend is running.");
    }
  }

  // Send ZIP + requirements to FastAPI POST /api/evaluate
  async function handleRunEvaluation(e) {
    e.preventDefault();
    if (!selectedFile) {
      setErrorMessage("Please upload a project .zip file (or click 'Load Sample Project ZIP').");
      return;
    }

    setErrorMessage("");
    setIsEvaluating(true);
    setElapsedSeconds(0);
    setPipelineStatus({
      current_step: "extract",
      message: "Uploading ZIP and starting sequential 5-agent workflow...",
      completed_steps: [],
    });

    try {
      const formData = new FormData();
      formData.append("file", selectedFile);
      formData.append("requirements", requirementsText);
      formData.append("api_key", apiKeyInput.trim());

      const res = await fetch("/api/evaluate", {
        method: "POST",
        body: formData,
      });

      const data = await res.json();
      if (!res.ok) {
        throw new Error(data.detail || "Evaluation request failed.");
      }

      setCurrentResult(data);
      setHistoryList((prev) => [data, ...prev.filter((item) => item.id !== data.id)]);
      setActiveAgentTab("requirements");
      setActivePage("results");
    } catch (err) {
      setErrorMessage(err.message || "Unable to complete evaluation.");
    } finally {
      setIsEvaluating(false);
    }
  }

  // Download PDF generated by backend /api/report/pdf
  async function handleDownloadPdf(resultObj) {
    if (!resultObj) return;
    setIsDownloadingPdf(true);
    try {
      const res = await fetch("/api/report/pdf", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(resultObj),
      });
      if (!res.ok) throw new Error("Failed to generate PDF report.");

      const blob = await res.blob();
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement("a");
      const baseName = (resultObj.project_name || "project").replace(".zip", "");
      link.href = url;
      link.download = `${baseName}_evaluation_report.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setErrorMessage(err.message || "PDF export failed.");
    } finally {
      setIsDownloadingPdf(false);
    }
  }

  // Render responsive 4-axis SVG Radar Chart for the current result
  function renderRadarChart(agents) {
    const size = 250;
    const center = size / 2;
    const maxRadius = 82;
    const axes = [
      { key: "requirements", label: "Requirements", angle: -Math.PI / 2 },
      { key: "code_quality", label: "Code Quality", angle: 0 },
      { key: "testing", label: "Testing", angle: Math.PI / 2 },
      { key: "documentation", label: "Docs", angle: Math.PI },
    ];

    const gridLevels = [0.25, 0.5, 0.75, 1];

    const dataPoints = axes
      .map((axis) => {
        const val = Number(agents?.[axis.key]?.score || 0) / 100;
        const x = center + Math.cos(axis.angle) * maxRadius * val;
        const y = center + Math.sin(axis.angle) * maxRadius * val;
        return `${x.toFixed(1)},${y.toFixed(1)}`;
      })
      .join(" ");

    return (
      <svg viewBox={`0 0 ${size} ${size}`} style={{ width: "100%", maxWidth: 260, display: "block", margin: "0 auto" }}>
        {gridLevels.map((lvl) => {
          const pts = axes
            .map((a) => {
              const x = center + Math.cos(a.angle) * maxRadius * lvl;
              const y = center + Math.sin(a.angle) * maxRadius * lvl;
              return `${x.toFixed(1)},${y.toFixed(1)}`;
            })
            .join(" ");
          return (
            <polygon
              key={lvl}
              points={pts}
              fill="none"
              stroke="rgba(148, 163, 184, 0.18)"
              strokeWidth="1"
            />
          );
        })}

        {axes.map((a) => {
          const x = center + Math.cos(a.angle) * maxRadius;
          const y = center + Math.sin(a.angle) * maxRadius;
          return (
            <line
              key={a.key}
              x1={center}
              y1={center}
              x2={x}
              y2={y}
              stroke="rgba(148, 163, 184, 0.22)"
              strokeWidth="1"
            />
          );
        })}

        <polygon
          points={dataPoints}
          fill="rgba(139, 92, 246, 0.28)"
          stroke="#8b5cf6"
          strokeWidth="2.5"
        />

        {axes.map((a) => {
          const val = Number(agents?.[a.key]?.score || 0) / 100;
          const px = center + Math.cos(a.angle) * maxRadius * val;
          const py = center + Math.sin(a.angle) * maxRadius * val;
          const lx = center + Math.cos(a.angle) * (maxRadius + 24);
          const ly = center + Math.sin(a.angle) * (maxRadius + 18);
          return (
            <g key={a.key}>
              <circle cx={px} cy={py} r="4.5" fill="#3b82f6" stroke="#fff" strokeWidth="1.5" />
              <text
                x={lx}
                y={ly + 4}
                textAnchor="middle"
                fill="#cbd5e1"
                fontSize="10.5"
                fontWeight="600"
              >
                {a.label}
              </text>
            </g>
          );
        })}
      </svg>
    );
  }

  // Render Large Animated Radial Score Ring
  function renderScoreRing(overallScore, gradeBand) {
    const radius = 84;
    const circumference = 2 * Math.PI * radius;
    const progress = Math.max(0, Math.min(100, overallScore || 0));
    const dashOffset = circumference - (progress / 100) * circumference;
    const color = getScoreColor(progress);

    return (
      <div className="score-ring-wrap">
        <svg width="210" height="210" viewBox="0 0 210 210" style={{ transform: "rotate(-90deg)" }}>
          <defs>
            <linearGradient id="scoreGrad" x1="0%" y1="0%" x2="100%" y2="100%">
              <stop offset="0%" stopColor="#8b5cf6" />
              <stop offset="55%" stopColor="#3b82f6" />
              <stop offset="100%" stopColor={color} />
            </linearGradient>
          </defs>
          <circle
            cx="105"
            cy="105"
            r={radius}
            fill="none"
            stroke="rgba(148, 163, 184, 0.14)"
            strokeWidth="14"
          />
          <circle
            cx="105"
            cy="105"
            r={radius}
            fill="none"
            stroke="url(#scoreGrad)"
            strokeWidth="14"
            strokeLinecap="round"
            strokeDasharray={circumference}
            strokeDashoffset={dashOffset}
            style={{ transition: "stroke-dashoffset 1s cubic-bezier(0.22, 1, 0.36, 1)" }}
          />
        </svg>
        <div className="score-ring-center">
          <div className="score-number" style={{ color }}>
            {overallScore}
          </div>
          <div className="score-denom">out of 100</div>
          <div className="badge badge-purple" style={{ marginTop: 8 }}>
            {gradeBand}
          </div>
        </div>
      </div>
    );
  }

  // -------------------- PAGE 1: NEW EVALUATION --------------------
  function renderEvaluatePage() {
    return (
      <div className="fade-in">
        <div className="page-header">
          <div>
            <h1 className="page-title">Multi-Agent Project Evaluator</h1>
            <p className="page-subtitle">
              Upload a project ZIP archive and let 5 sequential Gemini specialist agents audit features, code quality, tests, and documentation.
            </p>
          </div>
          <button type="button" className="btn btn-secondary" onClick={handleLoadSampleZip} disabled={isEvaluating}>
            <Sparkles size={16} />
            Load Sample Project ZIP
          </button>
        </div>

        <div className="evaluate-layout">
          {/* Left Column: Upload & Form */}
          <form className="glass-card" onSubmit={handleRunEvaluation}>
            <div className="card-title-row">
              <div className="card-title">
                <UploadCloud size={19} color="#a78bfa" />
                Project Submission
              </div>
              <span className="badge badge-blue">Static AI Inspection</span>
            </div>

            {/* Drag-and-drop Dropzone */}
            <div
              className={`dropzone ${isDragging ? "dragging" : ""}`}
              onClick={() => fileInputRef.current?.click()}
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleFileSelected(e.dataTransfer.files?.[0]);
              }}
            >
              <input
                ref={fileInputRef}
                type="file"
                accept=".zip"
                style={{ display: "none" }}
                onChange={(e) => handleFileSelected(e.target.files?.[0])}
              />
              <div className="dropzone-icon">
                <Archive size={26} />
              </div>
              <div style={{ fontWeight: 700, fontSize: "1rem", marginBottom: 4 }}>
                Drop your project <span className="mono">.zip</span> here or click to browse
              </div>
              <div style={{ color: "var(--text-secondary)", fontSize: "0.84rem" }}>
                Automatically skips <span className="mono">node_modules</span>, <span className="mono">.git</span>, and binary assets
              </div>
            </div>

            {selectedFile && (
              <div className="selected-file-box">
                <div style={{ display: "flex", alignItems: "center", gap: 11, minWidth: 0 }}>
                  <FileCode2 size={20} color="#6ee7b7" />
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontWeight: 600, fontSize: "0.92rem", overflow: "hidden", textOverflow: "ellipsis" }}>
                      {selectedFile.name}
                    </div>
                    <div style={{ color: "var(--text-secondary)", fontSize: "0.78rem" }}>
                      {formatBytes(selectedFile.size)} • Ready for 5-agent analysis
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setSelectedFile(null)}
                  disabled={isEvaluating}
                >
                  <Trash2 size={14} /> Remove
                </button>
              </div>
            )}

            {/* Requirements / Specification Input */}
            <div style={{ marginTop: 20 }}>
              <div className="field-label">
                <span>Project Requirements / Evaluation Rubric (Optional)</span>
                <span style={{ fontWeight: 400, color: "var(--text-muted)" }}>Used by Requirements Agent</span>
              </div>
              <textarea
                className="textarea"
                placeholder="Describe expected features, endpoints, pages, or grading criteria. If left blank, the Requirements Agent infers goals from README and code..."
                value={requirementsText}
                onChange={(e) => setRequirementsText(e.target.value)}
                disabled={isEvaluating}
              />
              <div className="preset-row">
                {REQUIREMENT_PRESETS.map((preset) => (
                  <button
                    key={preset.title}
                    type="button"
                    className="btn btn-ghost"
                    onClick={() => setRequirementsText(preset.text)}
                    disabled={isEvaluating}
                  >
                    + {preset.title}
                  </button>
                ))}
              </div>
            </div>

            {/* Optional API Key Override */}
            <div style={{ marginTop: 18 }}>
              <div className="field-label">
                <span style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <KeyRound size={14} />
                  Gemini API Key
                </span>
                <button
                  type="button"
                  className="btn btn-ghost"
                  onClick={() => setShowKeyField((prev) => !prev)}
                >
                  {showKeyField ? "Hide" : health.hasEnvKey ? "Override .env key" : "Enter Key"}
                </button>
              </div>

              {!showKeyField && health.hasEnvKey && (
                <div className="alert-info">
                  <ShieldCheck size={17} style={{ flexShrink: 0, marginTop: 2 }} />
                  <span>
                    Server <span className="mono">GEMINI_API_KEY</span> is loaded from <span className="mono">backend/.env</span>. You can run evaluations immediately.
                  </span>
                </div>
              )}

              {showKeyField && (
                <input
                  type="password"
                  className="input mono"
                  placeholder="Paste AIza... Gemini API key (or set GEMINI_API_KEY in backend/.env)"
                  value={apiKeyInput}
                  onChange={(e) => setApiKeyInput(e.target.value)}
                  disabled={isEvaluating}
                />
              )}
            </div>

            {errorMessage && (
              <div className="alert-error">
                <AlertCircle size={18} style={{ flexShrink: 0, marginTop: 2 }} />
                <span>{errorMessage}</span>
              </div>
            )}

            <div style={{ marginTop: 22, display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, flexWrap: "wrap" }}>
              <span style={{ fontSize: "0.8rem", color: "var(--text-muted)" }}>
                Sequential SDK calls • Model: <span className="mono">{health.model}</span>
              </span>
              <button type="submit" className="btn btn-primary" disabled={isEvaluating || !selectedFile}>
                {isEvaluating ? (
                  <>
                    <Loader2 size={17} className="spin" />
                    Running Agents ({elapsedSeconds}s)...
                  </>
                ) : (
                  <>
                    <Play size={16} />
                    Run 5-Agent Evaluation
                  </>
                )}
              </button>
            </div>
          </form>

          {/* Right Column: Live Agent Activity Timeline */}
          <div className="glass-card">
            <div className="card-title-row">
              <div className="card-title">
                <Activity size={19} color="#60a5fa" />
                Agent Activity Timeline
              </div>
              {isEvaluating ? (
                <span className="badge badge-purple">
                  <Loader2 size={12} className="spin" /> Live ({elapsedSeconds}s)
                </span>
              ) : (
                <span className="badge badge-blue">Sequential Pipeline</span>
              )}
            </div>

            <div className="alert-info" style={{ marginBottom: 14 }}>
              <Cpu size={16} style={{ flexShrink: 0, marginTop: 2 }} />
              <span>{pipelineStatus.message}</span>
            </div>

            <div className="timeline">
              {PIPELINE_STEPS.map((step) => {
                const Icon = step.icon;
                const isDone = pipelineStatus.completed_steps?.includes(step.id);
                const isActive = isEvaluating && pipelineStatus.current_step === step.id && !isDone;

                return (
                  <div
                    key={step.id}
                    className={`timeline-item ${isDone ? "done" : ""} ${isActive ? "active" : ""}`}
                  >
                    <div className="timeline-badge">
                      {isDone ? (
                        <CheckCircle2 size={17} />
                      ) : isActive ? (
                        <Loader2 size={17} className="spin" />
                      ) : (
                        <Icon size={17} />
                      )}
                    </div>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                        <span style={{ fontWeight: 600, fontSize: "0.9rem" }}>{step.label}</span>
                        {isDone && <span className="badge badge-emerald">Done</span>}
                        {isActive && <span className="badge badge-purple">Working</span>}
                      </div>
                      <div style={{ color: "var(--text-secondary)", fontSize: "0.8rem", marginTop: 2 }}>
                        {step.desc}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // -------------------- PAGE 2: RESULTS DASHBOARD --------------------
  function renderResultsPage() {
    if (!currentResult) {
      return (
        <div className="glass-card empty-state fade-in">
          <div className="empty-icon">
            <BarChart3 size={30} />
          </div>
          <h2 style={{ fontSize: "1.3rem", fontWeight: 700, marginBottom: 8 }}>
            No Evaluation Report Yet
          </h2>
          <p style={{ color: "var(--text-secondary)", fontSize: "0.92rem", marginBottom: 22 }}>
            Upload a project ZIP file on the New Evaluation page to run all 5 Gemini specialist agents and view detailed scores, evidence, and PDF exports.
          </p>
          <button type="button" className="btn btn-primary" onClick={() => setActivePage("evaluate")}>
            Start New Evaluation <ArrowRight size={16} />
          </button>
        </div>
      );
    }

    const { score_summary, agents, final_evaluation, file_stats } = currentResult;
    const activeReport = agents?.[activeAgentTab] || {};
    const activeMeta = AGENT_META.find((m) => m.key === activeAgentTab) || AGENT_META[0];

    return (
      <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: 22 }}>
        {/* Header Bar */}
        <div className="page-header" style={{ marginBottom: 4 }}>
          <div>
            <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <h1 className="page-title">{currentResult.project_name}</h1>
              <span className="badge badge-purple">{currentResult.duration_seconds}s</span>
              <span className="badge badge-blue">{file_stats?.analyzed_file_count || 0} files inspected</span>
            </div>
            <p className="page-subtitle">
              Evaluated on {currentResult.evaluated_at} • Static inspection only (code was not executed &amp; tests were not run)
            </p>
          </div>

          <div style={{ display: "flex", gap: 10, flexWrap: "wrap" }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => handleDownloadPdf(currentResult)}
              disabled={isDownloadingPdf}
            >
              {isDownloadingPdf ? <Loader2 size={16} className="spin" /> : <Download size={16} />}
              Download PDF Report
            </button>
            <button type="button" className="btn btn-primary" onClick={() => setActivePage("evaluate")}>
              New Evaluation
            </button>
          </div>
        </div>

        {/* Overall Score Hero + Weighted Breakdown */}
        <div className="glass-card score-hero">
          <div style={{ textAlign: "center" }}>
            {renderScoreRing(score_summary?.overall_score, score_summary?.grade_band)}
            <div className="mono" style={{ fontSize: "0.75rem", color: "var(--text-muted)", marginTop: 10 }}>
              (Req×0.30) + (Qual×0.30) + (Test×0.20) + (Doc×0.20)
            </div>
          </div>

          <div className="grid-2">
            {AGENT_META.map((meta) => {
              const Icon = meta.icon;
              const rawScore = Number(agents?.[meta.key]?.score || 0);
              const contrib = score_summary?.weighted_contributions?.[meta.key] ?? 0;
              return (
                <div
                  key={meta.key}
                  className="glass-card interactive"
                  style={{ padding: 16, cursor: "pointer" }}
                  onClick={() => setActiveAgentTab(meta.key)}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 10 }}>
                    <div style={{ display: "flex", alignItems: "center", gap: 8, fontWeight: 700, fontSize: "0.94rem" }}>
                      <Icon size={17} color={meta.color} />
                      {meta.label}
                    </div>
                    <span className="badge badge-blue">Weight {meta.weight}</span>
                  </div>
                  <div style={{ display: "flex", alignItems: "baseline", justifyContent: "space-between", marginBottom: 8 }}>
                    <span style={{ fontSize: "1.6rem", fontWeight: 800, color: getScoreColor(rawScore) }}>
                      {rawScore}
                      <span style={{ fontSize: "0.85rem", color: "var(--text-muted)", fontWeight: 500 }}>/100</span>
                    </span>
                    <span style={{ fontSize: "0.8rem", color: "var(--text-secondary)" }}>
                      +{contrib} pts to total
                    </span>
                  </div>
                  <div className="progress-track">
                    <div
                      className="progress-fill"
                      style={{
                        width: `${rawScore}%`,
                        background: `linear-gradient(90deg, ${meta.color}, #60a5fa)`,
                      }}
                    />
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Charts Row: Radar Chart + Weighted Contribution Bars */}
        <div className="grid-2">
          <div className="glass-card">
            <div className="card-title-row">
              <div className="card-title">
                <BarChart3 size={18} color="#a78bfa" />
                4-Dimension Capability Radar
              </div>
              <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>Balanced coverage view</span>
            </div>
            {renderRadarChart(agents)}
          </div>

          <div className="glass-card">
            <div className="card-title-row">
              <div className="card-title">
                <Sparkles size={18} color="#38bdf8" />
                Weighted Score Contributions
              </div>
              <span style={{ fontSize: "0.78rem", color: "var(--text-muted)" }}>
                Sum = {score_summary?.overall_score} / 100
              </span>
            </div>

            <div style={{ display: "flex", flexDirection: "column", gap: 16, marginTop: 8 }}>
              {AGENT_META.map((meta) => {
                const maxPts = meta.weight === "30%" ? 30 : 20;
                const earned = Number(score_summary?.weighted_contributions?.[meta.key] || 0);
                const pct = Math.min(100, (earned / maxPts) * 100);
                return (
                  <div key={meta.key}>
                    <div style={{ display: "flex", justifyContent: "space-between", fontSize: "0.86rem", marginBottom: 6 }}>
                      <span style={{ fontWeight: 600 }}>{meta.label} ({meta.weight})</span>
                      <span className="mono" style={{ color: "#cbd5e1" }}>
                        {earned} / {maxPts} pts
                      </span>
                    </div>
                    <div className="progress-track" style={{ height: 11 }}>
                      <div
                        className="progress-fill"
                        style={{
                          width: `${pct}%`,
                          background: meta.color,
                        }}
                      />
                    </div>
                  </div>
                );
              })}
            </div>
          </div>
        </div>

        {/* Final Evaluator Executive Summary */}
        <div className="glass-card">
          <div className="card-title-row">
            <div className="card-title">
              <Sparkles size={19} color="#c084fc" />
              Final Evaluator Synthesis (Agent 5)
            </div>
            <span className="badge badge-purple">Grounded in 4 Specialist Reports</span>
          </div>

          <p style={{ color: "#e2e8f0", fontSize: "0.96rem", lineHeight: 1.65, marginBottom: 20 }}>
            {final_evaluation?.overall_explanation}
          </p>

          <div className="grid-2" style={{ marginBottom: 20 }}>
            <div>
              <h4 style={{ fontSize: "0.9rem", fontWeight: 700, color: "#6ee7b7", marginBottom: 10 }}>
                Strengths
              </h4>
              <ul className="bullet-list">
                {(final_evaluation?.strengths || []).map((item, idx) => (
                  <li key={idx} className="bullet-item">
                    <CheckCircle2 size={16} color="#10b981" style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>

            <div>
              <h4 style={{ fontSize: "0.9rem", fontWeight: 700, color: "#fda4af", marginBottom: 10 }}>
                Weaknesses
              </h4>
              <ul className="bullet-list">
                {(final_evaluation?.weaknesses || []).map((item, idx) => (
                  <li key={idx} className="bullet-item">
                    <AlertTriangle size={16} color="#f43f5e" style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{item}</span>
                  </li>
                ))}
              </ul>
            </div>
          </div>

          {final_evaluation?.prioritized_suggestions?.length > 0 && (
            <div>
              <h4 style={{ fontSize: "0.92rem", fontWeight: 700, color: "#93c5fd", marginBottom: 10 }}>
                Prioritized Action Plan
              </h4>
              <div className="grid-2">
                {final_evaluation.prioritized_suggestions.map((sug, idx) => (
                  <div
                    key={idx}
                    style={{
                      padding: 14,
                      borderRadius: 12,
                      background: "rgba(8, 13, 28, 0.65)",
                      border: "1px solid var(--glass-border)",
                    }}
                  >
                    <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, marginBottom: 6 }}>
                      <span style={{ fontWeight: 700, fontSize: "0.9rem" }}>{sug.title}</span>
                      <span className={getPriorityBadgeClass(sug.priority)}>{sug.priority}</span>
                    </div>
                    <p style={{ fontSize: "0.84rem", color: "var(--text-secondary)", marginBottom: 8 }}>
                      {sug.reason}
                    </p>
                    {sug.target_files?.length > 0 && (
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 6 }}>
                        {sug.target_files.map((fname, fIdx) => (
                          <span key={fIdx} className="badge badge-blue mono" style={{ fontSize: "0.72rem" }}>
                            {fname}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Specialist Agent Deep-Dive Tabs */}
        <div className="glass-card">
          <div className="card-title-row">
            <div className="card-title">
              <Layers size={19} color="#60a5fa" />
              Specialist Agent Deep-Dive
            </div>
            <span className="badge badge-purple" style={{ fontSize: "0.82rem" }}>
              Score: {activeReport.score ?? 0} / 100
            </span>
          </div>

          <div className="tab-bar">
            {AGENT_META.map((meta) => {
              const Icon = meta.icon;
              return (
                <button
                  key={meta.key}
                  type="button"
                  className={`tab-btn ${activeAgentTab === meta.key ? "active" : ""}`}
                  onClick={() => setActiveAgentTab(meta.key)}
                >
                  <Icon size={16} color={meta.color} />
                  {meta.label}
                  <span className="mono" style={{ fontSize: "0.78rem", opacity: 0.85 }}>
                    ({agents?.[meta.key]?.score ?? 0})
                  </span>
                </button>
              );
            })}
          </div>

          <div className="grid-2" style={{ gap: 18 }}>
            <div>
              <h4 style={{ fontSize: "0.88rem", fontWeight: 700, color: "#93c5fd", marginBottom: 8 }}>
                Findings ({activeMeta.label})
              </h4>
              <ul className="bullet-list">
                {(activeReport.findings || []).map((item, idx) => (
                  <li key={idx} className="bullet-item">
                    <CheckCircle2 size={15} color="#3b82f6" style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{item}</span>
                  </li>
                ))}
                {(!activeReport.findings || activeReport.findings.length === 0) && (
                  <li className="bullet-item">No findings recorded.</li>
                )}
              </ul>
            </div>

            <div>
              <h4 style={{ fontSize: "0.88rem", fontWeight: 700, color: "#fda4af", marginBottom: 8 }}>
                Issues Detected
              </h4>
              <ul className="bullet-list">
                {(activeReport.issues || []).map((item, idx) => (
                  <li key={idx} className="bullet-item">
                    <AlertCircle size={15} color="#f43f5e" style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{item}</span>
                  </li>
                ))}
                {(!activeReport.issues || activeReport.issues.length === 0) && (
                  <li className="bullet-item">No major issues reported.</li>
                )}
              </ul>
            </div>

            <div>
              <h4 style={{ fontSize: "0.88rem", fontWeight: 700, color: "#67e8f9", marginBottom: 8 }}>
                File Evidence Cited
              </h4>
              <ul className="bullet-list">
                {(activeReport.evidence || []).map((item, idx) => (
                  <li key={idx} className="bullet-item evidence-item">
                    <FileText size={15} color="#06b6d4" style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{item}</span>
                  </li>
                ))}
                {(!activeReport.evidence || activeReport.evidence.length === 0) && (
                  <li className="bullet-item">No file evidence listed.</li>
                )}
              </ul>
            </div>

            <div>
              <h4 style={{ fontSize: "0.88rem", fontWeight: 700, color: "#6ee7b7", marginBottom: 8 }}>
                Improvement Suggestions
              </h4>
              <ul className="bullet-list">
                {(activeReport.suggestions || []).map((item, idx) => (
                  <li key={idx} className="bullet-item">
                    <ArrowRight size={15} color="#10b981" style={{ flexShrink: 0, marginTop: 2 }} />
                    <span>{item}</span>
                  </li>
                ))}
                {(!activeReport.suggestions || activeReport.suggestions.length === 0) && (
                  <li className="bullet-item">No suggestions listed.</li>
                )}
              </ul>
            </div>
          </div>
        </div>

        {/* Analyzed Files Inspector */}
        <div className="glass-card">
          <div className="card-title-row" style={{ marginBottom: showFilesInspector ? 14 : 0 }}>
            <div className="card-title">
              <FolderOpen size={18} color="#94a3b8" />
              Uploaded ZIP File Inspector ({file_stats?.analyzed_file_count || 0} readable, {file_stats?.skipped_count || 0} skipped)
            </div>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => setShowFilesInspector((prev) => !prev)}
            >
              {showFilesInspector ? "Hide Files" : "Inspect Files"}
            </button>
          </div>

          {showFilesInspector && (
            <div style={{ overflowX: "auto" }}>
              <table style={{ width: "100%", borderCollapse: "collapse", fontSize: "0.84rem" }}>
                <thead>
                  <tr style={{ borderBottom: "1px solid var(--glass-border)", color: "var(--text-secondary)", textAlign: "left" }}>
                    <th style={{ padding: "8px 10px" }}>File Path</th>
                    <th style={{ padding: "8px 10px" }}>Lines</th>
                    <th style={{ padding: "8px 10px" }}>Size</th>
                    <th style={{ padding: "8px 10px" }}>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(file_stats?.files || []).map((f, idx) => (
                    <tr key={idx} style={{ borderBottom: "1px solid rgba(148, 163, 184, 0.08)" }}>
                      <td className="mono" style={{ padding: "8px 10px", color: "#e2e8f0" }}>{f.path}</td>
                      <td style={{ padding: "8px 10px" }}>{f.lines}</td>
                      <td style={{ padding: "8px 10px" }}>{formatBytes(f.size_bytes)}</td>
                      <td style={{ padding: "8px 10px" }}>
                        <span className={f.included_in_prompt ? "badge badge-emerald" : "badge badge-amber"}>
                          {f.note}
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </div>
    );
  }

  // -------------------- PAGE 3: HISTORY --------------------
  function renderHistoryPage() {
    return (
      <div className="fade-in">
        <div className="page-header">
          <div>
            <h1 className="page-title">Evaluation History</h1>
            <p className="page-subtitle">
              Session reports stored in FastAPI memory. Open any evaluation or export its PDF report.
            </p>
          </div>
          <button type="button" className="btn btn-primary" onClick={() => setActivePage("evaluate")}>
            + New Evaluation
          </button>
        </div>

        {historyList.length === 0 ? (
          <div className="glass-card empty-state">
            <div className="empty-icon">
              <History size={30} />
            </div>
            <h2 style={{ fontSize: "1.25rem", fontWeight: 700, marginBottom: 8 }}>No Past Evaluations</h2>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.9rem", marginBottom: 20 }}>
              Once you analyze a project ZIP file, it will appear here for quick comparison and PDF downloads.
            </p>
            <button type="button" className="btn btn-primary" onClick={() => setActivePage("evaluate")}>
              Run First Evaluation
            </button>
          </div>
        ) : (
          <div className="grid-2">
            {historyList.map((item) => {
              const score = item.score_summary?.overall_score ?? 0;
              return (
                <div key={item.id} className="glass-card interactive">
                  <div style={{ display: "flex", justifyContent: "space-between", alignItems: "flex-start", gap: 12, marginBottom: 14 }}>
                    <div>
                      <div style={{ fontWeight: 700, fontSize: "1.05rem" }}>{item.project_name}</div>
                      <div style={{ fontSize: "0.8rem", color: "var(--text-secondary)", marginTop: 3 }}>
                        {item.evaluated_at} • {item.file_stats?.analyzed_file_count || 0} files • {item.duration_seconds}s
                      </div>
                    </div>
                    <div style={{ textAlign: "right" }}>
                      <div style={{ fontSize: "1.55rem", fontWeight: 800, color: getScoreColor(score), lineHeight: 1 }}>
                        {score}
                      </div>
                      <div style={{ fontSize: "0.72rem", color: "var(--text-muted)" }}>/ 100</div>
                    </div>
                  </div>

                  <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 16 }}>
                    {AGENT_META.map((m) => (
                      <span key={m.key} className="badge badge-blue">
                        {m.label}: {item.agents?.[m.key]?.score ?? 0}
                      </span>
                    ))}
                  </div>

                  <div style={{ display: "flex", gap: 10 }}>
                    <button
                      type="button"
                      className="btn btn-primary"
                      style={{ flex: 1 }}
                      onClick={() => {
                        setCurrentResult(item);
                        setActivePage("results");
                      }}
                    >
                      View Report
                    </button>
                    <button
                      type="button"
                      className="btn btn-secondary"
                      onClick={() => handleDownloadPdf(item)}
                    >
                      <Download size={15} /> PDF
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    );
  }

  // -------------------- PAGE 4: ARCHITECTURE & VIVA VIEW --------------------
  function renderArchitecturePage() {
    return (
      <div className="fade-in" style={{ display: "flex", flexDirection: "column", gap: 20 }}>
        <div className="page-header" style={{ marginBottom: 4 }}>
          <div>
            <h1 className="page-title">System Architecture &amp; Scoring</h1>
            <p className="page-subtitle">
              Beginner-friendly visual overview of how React, FastAPI, Python ZIP extraction, and 5 sequential Gemini agents work together.
            </p>
          </div>
        </div>

        <div className="glass-card">
          <div className="card-title-row">
            <div className="card-title">
              <Cpu size={19} color="#a78bfa" />
              6-Step Sequential Workflow
            </div>
            <span className="badge badge-purple">No LangChain / No CrewAI</span>
          </div>

          <div className="grid-3">
            {PIPELINE_STEPS.map((step) => {
              const Icon = step.icon;
              return (
                <div
                  key={step.id}
                  style={{
                    padding: 16,
                    borderRadius: 14,
                    background: "rgba(8, 13, 28, 0.65)",
                    border: "1px solid var(--glass-border)",
                  }}
                >
                  <div style={{ display: "flex", alignItems: "center", gap: 10, marginBottom: 8 }}>
                    <div className="timeline-badge" style={{ background: "rgba(139, 92, 246, 0.2)", color: "#c4b5fd" }}>
                      <Icon size={17} />
                    </div>
                    <span style={{ fontWeight: 700, fontSize: "0.92rem" }}>{step.label}</span>
                  </div>
                  <p style={{ fontSize: "0.84rem", color: "var(--text-secondary)" }}>{step.desc}</p>
                </div>
              );
            })}
          </div>
        </div>

        <div className="grid-2">
          <div className="glass-card">
            <div className="card-title">
              <BarChart3 size={18} color="#3b82f6" />
              Deterministic Python Score Formula
            </div>
            <p style={{ color: "var(--text-secondary)", fontSize: "0.88rem", margin: "10px 0 14px" }}>
              To prevent the AI from hallucinating or changing math, Python calculates the final score using fixed weights:
            </p>
            <div
              className="mono"
              style={{
                padding: 14,
                borderRadius: 12,
                background: "rgba(5, 9, 20, 0.85)",
                border: "1px solid rgba(139, 92, 246, 0.3)",
                color: "#c4b5fd",
                fontSize: "0.85rem",
                lineHeight: 1.7,
              }}
            >
              Overall Score =<br />
              &nbsp;&nbsp;(Requirements × 0.30) +<br />
              &nbsp;&nbsp;(Code Quality × 0.30) +<br />
              &nbsp;&nbsp;(Testing × 0.20) +<br />
              &nbsp;&nbsp;(Documentation × 0.20)
            </div>
          </div>

          <div className="glass-card">
            <div className="card-title">
              <ShieldCheck size={18} color="#10b981" />
              Simple Two-File Core Design
            </div>
            <ul className="bullet-list" style={{ marginTop: 12 }}>
              <li className="bullet-item">
                <Code2 size={16} color="#8b5cf6" style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  <strong>Frontend (<span className="mono">frontend/src/App.jsx</span>):</strong> All pages, upload dropzone, charts, timeline, and PDF download trigger in one React file.
                </span>
              </li>
              <li className="bullet-item">
                <Cpu size={16} color="#3b82f6" style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  <strong>Backend (<span className="mono">backend/main.py</span>):</strong> Simple Python functions using FastAPI, <span className="mono">zipfile</span>, <span className="mono">google-genai</span> SDK, and <span className="mono">fpdf2</span>.
                </span>
              </li>
              <li className="bullet-item">
                <AlertCircle size={16} color="#f59e0b" style={{ flexShrink: 0, marginTop: 2 }} />
                <span>
                  <strong>Honest Static Review:</strong> Agents inspect source text only and never falsely claim code was executed or tests were run.
                </span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="app-shell">
      {/* Sidebar Navigation */}
      <aside className="sidebar">
        <div>
          <div className="brand">
            <div className="brand-icon">
              <Sparkles size={20} />
            </div>
            <div>
              <div className="brand-title">EvalForge AI</div>
              <div className="brand-sub">5-Agent Code Reviewer</div>
            </div>
          </div>

          <nav className="nav-list">
            <button
              type="button"
              className={`nav-btn ${activePage === "evaluate" ? "active" : ""}`}
              onClick={() => setActivePage("evaluate")}
            >
              <span className="nav-btn-left">
                <UploadCloud size={18} />
                New Evaluation
              </span>
            </button>

            <button
              type="button"
              className={`nav-btn ${activePage === "results" ? "active" : ""}`}
              onClick={() => setActivePage("results")}
            >
              <span className="nav-btn-left">
                <BarChart3 size={18} />
                Results Dashboard
              </span>
              {currentResult && (
                <span className="nav-badge">{currentResult.score_summary?.overall_score}</span>
              )}
            </button>

            <button
              type="button"
              className={`nav-btn ${activePage === "history" ? "active" : ""}`}
              onClick={() => setActivePage("history")}
            >
              <span className="nav-btn-left">
                <History size={18} />
                History
              </span>
              {historyList.length > 0 && <span className="nav-badge">{historyList.length}</span>}
            </button>

            <button
              type="button"
              className={`nav-btn ${activePage === "architecture" ? "active" : ""}`}
              onClick={() => setActivePage("architecture")}
            >
              <span className="nav-btn-left">
                <Layers size={18} />
                Architecture
              </span>
            </button>
          </nav>
        </div>

        <div className="sidebar-footer">
          <div className="status-pill">
            <span className={`dot ${health.connected ? "ok" : "err"}`} />
            <span>{health.connected ? "FastAPI Connected" : "Backend Offline"}</span>
          </div>
          <div className="status-pill">
            <span className={`dot ${health.hasEnvKey || apiKeyInput.trim() ? "ok" : "warn"}`} />
            <span>
              {health.hasEnvKey
                ? "Gemini .env Key Ready"
                : apiKeyInput.trim()
                  ? "Custom Key Entered"
                  : "API Key Needed"}
            </span>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <main className="main-area">
        {activePage === "evaluate" && renderEvaluatePage()}
        {activePage === "results" && renderResultsPage()}
        {activePage === "history" && renderHistoryPage()}
        {activePage === "architecture" && renderArchitecturePage()}
      </main>
    </div>
  );
}

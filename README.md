# EvalForge AI — Multi-Agent Software Project Evaluator

A beginner-friendly, viva-ready **Multi-Agent AI Project Evaluator** built with **React + Vite**, **FastAPI**, and the official **Google GenAI Python SDK** (`google-genai`).

Upload any `.zip` project archive and run **5 sequential specialist Gemini agents** (Requirements, Code Quality, Testing, Documentation, and Final Evaluator) to receive a structured report, visual charts, and a downloadable PDF evaluation.

---

## Project Structure

```text
Agentic-AI/
├── backend/
│   ├── main.py             # FastAPI server, ZIP reader, 5 Gemini agent functions, scoring, PDF export
│   ├── requirements.txt    # Python dependencies
│   └── .env.example        # Sample environment config for GEMINI_API_KEY
├── frontend/
│   ├── index.html          # App HTML entry
│   ├── package.json        # React, Vite, Lucide icons
│   ├── vite.config.js      # Vite dev proxy (/api -> http://127.0.0.1:8000)
│   └── src/
│       ├── main.jsx        # React DOM mount
│       ├── index.css       # Dark navy glassmorphism styling & animations
│       └── App.jsx         # Full dashboard UI, dropzone, timeline, charts & page switching
└── README.md
```

---

## Quick Start

### 1. Configure Backend

```bash
cd backend
pip install -r requirements.txt
```

Create a `.env` file inside `backend/` (copied from `.env.example`):

```env
GEMINI_API_KEY=your_actual_gemini_api_key
GEMINI_MODEL=gemini-2.5-flash
```

Start the FastAPI backend:

```bash
uvicorn main:app --reload --port 8000
```

### 2. Start Frontend

Open a second terminal:

```bash
cd frontend
npm install
npm run dev
```

Visit **http://localhost:5173** in your browser. You can upload any `.zip` project or click **Load Sample Project ZIP** in the top-right to test the complete workflow immediately.

---

## Weighted Score Formula

The overall score is computed deterministically in Python (`calculate_overall_score` inside `backend/main.py`):

```text
Overall Score =
  (Requirements  × 0.30) +
  (Code Quality  × 0.30) +
  (Testing       × 0.20) +
  (Documentation × 0.20)
```

> **Note:** Evaluations are based strictly on static inspection of uploaded project files. The application does not execute uploaded code or run test suites.

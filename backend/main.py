"""
EvalForge AI — Multi-Agent Software Project Evaluator (Backend)
-----------------------------------------------------------------
All backend logic is kept in this single file using simple Python functions
(no custom classes, no LangChain/CrewAI, no complex abstractions) so every part
is easy to read and explain in a college viva.
"""

import io
import json
import os
import time
import uuid
import zipfile
from datetime import datetime, timezone

from dotenv import load_dotenv
from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import Response
from fpdf import FPDF
from google import genai
from google.genai import types

# Path to backend/.env so it is always found regardless of current working directory
ENV_FILE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), ".env")
load_dotenv(ENV_FILE_PATH)


def get_env_config():
    """Reload backend/.env and return (api_key, model_name) securely on the server."""
    load_dotenv(ENV_FILE_PATH, override=True)
    api_key = os.getenv("GEMINI_API_KEY", "").strip()
    model_name = os.getenv("GEMINI_MODEL", "gemini-2.5-flash").strip() or "gemini-2.5-flash"
    return api_key, model_name


DEFAULT_MODEL = get_env_config()[1]

# Create the FastAPI application
app = FastAPI(title="EvalForge AI — Multi-Agent Project Evaluator", version="1.0.0")

# Allow the React frontend (Vite dev server) to call this backend
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Simple in-memory storage for live progress polling and recent evaluations
evaluation_history = []
current_status = {
    "running": False,
    "current_step": "idle",
    "step_index": 0,
    "total_steps": 6,
    "message": "Ready to evaluate a project.",
    "completed_steps": [],
    "started_at": None,
}

# File extensions and folders we skip when reading an uploaded project ZIP
IGNORED_DIRS = {
    ".git",
    "node_modules",
    "__pycache__",
    ".venv",
    "venv",
    "env",
    "dist",
    "build",
    ".next",
    ".idea",
    ".vscode",
    "coverage",
}

BINARY_EXTENSIONS = {
    ".png", ".jpg", ".jpeg", ".gif", ".webp", ".ico", ".svg",
    ".pdf", ".zip", ".tar", ".gz", ".exe", ".dll", ".so", ".dylib",
    ".woff", ".woff2", ".ttf", ".eot", ".mp3", ".mp4", ".wav",
    ".pyc", ".pyo", ".class", ".jar", ".db", ".sqlite", ".lock",
}

MAX_SINGLE_FILE_BYTES = 60_000
MAX_TOTAL_CONTEXT_CHARS = 95_000


def update_progress(step_id, step_index, message, completed_steps):
    """Update the shared progress dictionary so the UI can poll /api/status."""
    current_status["running"] = step_id not in ("idle", "completed", "error")
    current_status["current_step"] = step_id
    current_status["step_index"] = step_index
    current_status["message"] = message
    current_status["completed_steps"] = list(completed_steps)


def is_ignored_path(file_path):
    """Return True if the file is inside a build/dependency folder or is binary."""
    normalized = file_path.replace("\\", "/")

    # Basic Zip Slip protection: skip absolute paths or parent traversal
    if normalized.startswith("/") or ".." in normalized.split("/"):
        return True

    parts = [p for p in normalized.split("/") if p]
    if any(part in IGNORED_DIRS for part in parts):
        return True

    _, ext = os.path.splitext(normalized.lower())
    if ext in BINARY_EXTENSIONS:
        return True

    if normalized.endswith("package-lock.json") or normalized.endswith("yarn.lock"):
        return True

    return False


def read_project_zip(zip_bytes):
    """
    Step 1: Read an uploaded ZIP archive in memory and extract readable source files.
    Returns a dictionary containing the file tree, file metadata, and combined text.
    """
    try:
        zip_buffer = io.BytesIO(zip_bytes)
        archive = zipfile.ZipFile(zip_buffer, "r")
    except zipfile.BadZipFile:
        raise HTTPException(status_code=400, detail="Uploaded file is not a valid ZIP archive.")

    all_tree_paths = []
    analyzed_files = []
    skipped_count = 0
    text_chunks = []
    total_chars = 0

    with archive:
        for info in sorted(archive.infolist(), key=lambda x: x.filename):
            if info.is_dir():
                continue

            clean_path = info.filename.replace("\\", "/").lstrip("./")
            if not clean_path:
                continue

            if is_ignored_path(clean_path):
                skipped_count += 1
                continue

            all_tree_paths.append(clean_path)

            if info.file_size > MAX_SINGLE_FILE_BYTES:
                skipped_count += 1
                analyzed_files.append({
                    "path": clean_path,
                    "size_bytes": info.file_size,
                    "lines": 0,
                    "included_in_prompt": False,
                    "note": "Skipped content (file larger than 60 KB)",
                })
                continue

            raw_bytes = archive.read(info.filename)
            # Skip files that appear to contain null bytes (binary content)
            if b"\x00" in raw_bytes:
                skipped_count += 1
                continue

            content = raw_bytes.decode("utf-8", errors="replace")
            line_count = len(content.splitlines())
            header = f"\n=== FILE: {clean_path} ({line_count} lines) ===\n"
            chunk = header + content + "\n"

            included = False
            if total_chars + len(chunk) <= MAX_TOTAL_CONTEXT_CHARS:
                text_chunks.append(chunk)
                total_chars += len(chunk)
                included = True

            analyzed_files.append({
                "path": clean_path,
                "size_bytes": info.file_size,
                "lines": line_count,
                "included_in_prompt": included,
                "note": "Analyzed" if included else "Listed in tree (context limit reached)",
            })

    if not analyzed_files:
        raise HTTPException(
            status_code=400,
            detail="No readable source or documentation files were found inside the ZIP archive.",
        )

    tree_summary = "\n".join(f"- {p}" for p in all_tree_paths[:200])
    combined_code = (
        f"PROJECT FILE TREE ({len(all_tree_paths)} readable files):\n"
        f"{tree_summary}\n\n"
        f"FILE CONTENTS:\n"
        + "".join(text_chunks)
    )

    return {
        "total_readable_files": len(all_tree_paths),
        "analyzed_file_count": len(analyzed_files),
        "skipped_count": skipped_count,
        "files": analyzed_files,
        "combined_context": combined_code,
    }


def clean_and_parse_json(raw_text, fallback_title):
    """
    Parse JSON returned by Gemini. Strips markdown code fences if present
    and guarantees every expected field exists.
    """
    text = (raw_text or "").strip()
    if text.startswith("```"):
        lines = text.splitlines()
        # Remove opening ```json or ``` and closing ```
        if lines and lines[0].startswith("```"):
            lines = lines[1:]
        if lines and lines[-1].strip() == "```":
            lines = lines[:-1]
        text = "\n".join(lines).strip()

    try:
        data = json.loads(text)
    except json.JSONDecodeError:
        # Attempt to extract JSON object if surrounded by extra prose
        start = text.find("{")
        end = text.rfind("}")
        if start != -1 and end != -1 and end > start:
            data = json.loads(text[start : end + 1])
        else:
            raise HTTPException(
                status_code=502,
                detail=f"{fallback_title} returned invalid JSON format.",
            )

    return data


def normalize_specialist_report(data, agent_label):
    """Ensure every specialist agent returns clean, consistent fields and a 0-100 score."""
    raw_score = data.get("score", 0)
    try:
        score = round(float(raw_score), 1)
    except (TypeError, ValueError):
        score = 0.0
    score = max(0.0, min(100.0, score))

    def to_string_list(value):
        if isinstance(value, list):
            return [str(item).strip() for item in value if str(item).strip()]
        if isinstance(value, str) and value.strip():
            return [value.strip()]
        return []

    return {
        "agent": agent_label,
        "score": score,
        "findings": to_string_list(data.get("findings")),
        "issues": to_string_list(data.get("issues")),
        "evidence": to_string_list(data.get("evidence")),
        "suggestions": to_string_list(data.get("suggestions")),
    }


def call_gemini(prompt, api_key):
    """
    Direct call to the official Google GenAI Python SDK.
    Requests JSON output with low temperature for consistent evaluation reports.
    """
    if not api_key or api_key == "your_gemini_api_key_here":
        raise HTTPException(
            status_code=400,
            detail="Missing Gemini API key. Add GEMINI_API_KEY in backend/.env or enter it in the form.",
        )

    _, model_name = get_env_config()
    try:
        client = genai.Client(api_key=api_key)
        response = client.models.generate_content(
            model=model_name,
            contents=prompt,
            config=types.GenerateContentConfig(
                response_mime_type="application/json",
                temperature=0.2,
            ),
        )
        return response.text
    except Exception as exc:
        # Never expose the API key in error responses or server logs
        safe_error = str(exc).replace(api_key, "***")
        raise HTTPException(
            status_code=502,
            detail=f"Gemini API error: {safe_error}",
        )


def run_requirements_agent(project_context, requirements_text, api_key):
    """
    Agent 1: Requirements Reviewer.
    Checks whether the project implements the requested features and user flows.
    """
    req_block = requirements_text.strip() or (
        "No explicit specification was provided. Infer the intended project requirements "
        "from the README, filenames, routes, and functions, and evaluate completeness."
    )

    prompt = f"""
You are Agent 1: the Requirements Reviewer in a software evaluation pipeline.
Your ONLY job is to inspect the uploaded source files statically and evaluate how well the project implements the expected features and requirements.

STRICT RULES:
- Base every claim strictly on the files provided below.
- Cite exact filenames in "evidence" wherever possible (e.g., "backend/main.py: defines /login route").
- NEVER claim that you executed the code, started a server, or ran tests. This is a static file review only.
- Return valid JSON ONLY matching this exact schema:
{{
  "score": <number between 0 and 100>,
  "findings": ["<positive or neutral observation about implemented features>"],
  "issues": ["<missing feature, incomplete requirement, or gap>"],
  "evidence": ["<filename: concrete observation>"],
  "suggestions": ["<actionable improvement suggestion>"]
}}

USER PROJECT REQUIREMENTS:
{req_block}

UPLOADED PROJECT FILES:
{project_context}
"""
    raw = call_gemini(prompt, api_key)
    parsed = clean_and_parse_json(raw, "Requirements Agent")
    return normalize_specialist_report(parsed, "Requirements Agent")


def run_code_quality_agent(project_context, api_key):
    """
    Agent 2: Code Quality Reviewer.
    Reviews code structure, readability, error handling, security smells, and possible bugs.
    """
    prompt = f"""
You are Agent 2: the Code Quality Reviewer in a software evaluation pipeline.
Your ONLY job is to inspect the uploaded source files statically and evaluate code structure, modularity, error handling, potential bugs, and basic security hygiene.

STRICT RULES:
- Base every claim strictly on the files provided below.
- Cite exact filenames in "evidence" wherever possible.
- NEVER claim that you executed the code, ran a linter, or observed runtime behavior.
- Return valid JSON ONLY matching this exact schema:
{{
  "score": <number between 0 and 100>,
  "findings": ["<observation about architecture, code clarity, or design>"],
  "issues": ["<possible bug, poor error handling, security risk, or code smell>"],
  "evidence": ["<filename: concrete code observation>"],
  "suggestions": ["<concrete refactoring or bug-fix suggestion>"]
}}

UPLOADED PROJECT FILES:
{project_context}
"""
    raw = call_gemini(prompt, api_key)
    parsed = clean_and_parse_json(raw, "Code Quality Agent")
    return normalize_specialist_report(parsed, "Code Quality Agent")


def run_testing_agent(project_context, api_key):
    """
    Agent 3: Testing Reviewer.
    Inspects available test files, test cases, assertions, and missing coverage.
    """
    prompt = f"""
You are Agent 3: the Testing Reviewer in a software evaluation pipeline.
Your ONLY job is to inspect the uploaded project statically to check for test files, test frameworks, assertions, edge-case coverage, and missing tests.

STRICT RULES:
- Base every claim strictly on the files provided below.
- If no test files exist in the project, clearly state that in "issues" and score accordingly.
- Cite exact filenames in "evidence" wherever possible.
- NEVER claim that tests were executed, passed, or failed at runtime. Only describe tests visible in the source files.
- Return valid JSON ONLY matching this exact schema:
{{
  "score": <number between 0 and 100>,
  "findings": ["<observation about existing test files, fixtures, or testability>"],
  "issues": ["<missing unit/integration tests, untested edge cases, or absent test suite>"],
  "evidence": ["<filename: concrete test observation>"],
  "suggestions": ["<specific test case or coverage improvement suggestion>"]
}}

UPLOADED PROJECT FILES:
{project_context}
"""
    raw = call_gemini(prompt, api_key)
    parsed = clean_and_parse_json(raw, "Testing Agent")
    return normalize_specialist_report(parsed, "Testing Agent")


def run_documentation_agent(project_context, api_key):
    """
    Agent 4: Documentation Reviewer.
    Reviews README, setup instructions, environment examples, docstrings, and comments.
    """
    prompt = f"""
You are Agent 4: the Documentation Reviewer in a software evaluation pipeline.
Your ONLY job is to inspect the uploaded project statically and evaluate README quality, setup/installation steps, configuration docs, inline comments, and docstrings.

STRICT RULES:
- Base every claim strictly on the files provided below.
- Cite exact filenames in "evidence" wherever possible.
- NEVER claim that you ran setup commands or verified external links.
- Return valid JSON ONLY matching this exact schema:
{{
  "score": <number between 0 and 100>,
  "findings": ["<observation about README, comments, docstrings, or API docs>"],
  "issues": ["<missing setup instructions, undocumented env vars, or unclear usage>"],
  "evidence": ["<filename: concrete documentation observation>"],
  "suggestions": ["<specific documentation improvement suggestion>"]
}}

UPLOADED PROJECT FILES:
{project_context}
"""
    raw = call_gemini(prompt, api_key)
    parsed = clean_and_parse_json(raw, "Documentation Agent")
    return normalize_specialist_report(parsed, "Documentation Agent")


def calculate_overall_score(req_score, qual_score, test_score, doc_score):
    """
    Calculate the deterministic overall project score in Python using fixed weights:
      Requirements:  30%
      Code Quality:  30%
      Testing:       20%
      Documentation: 20%
    """
    weighted_req = round(req_score * 0.30, 2)
    weighted_qual = round(qual_score * 0.30, 2)
    weighted_test = round(test_score * 0.20, 2)
    weighted_doc = round(doc_score * 0.20, 2)
    overall = round(weighted_req + weighted_qual + weighted_test + weighted_doc, 1)

    if overall >= 85:
        grade_band = "Excellent"
    elif overall >= 70:
        grade_band = "Strong"
    elif overall >= 50:
        grade_band = "Needs Improvement"
    else:
        grade_band = "Early / Incomplete"

    return {
        "overall_score": overall,
        "grade_band": grade_band,
        "weights": {
            "requirements": 0.30,
            "code_quality": 0.30,
            "testing": 0.20,
            "documentation": 0.20,
        },
        "weighted_contributions": {
            "requirements": weighted_req,
            "code_quality": weighted_qual,
            "testing": weighted_test,
            "documentation": weighted_doc,
        },
    }


def run_final_evaluator_agent(agent_reports, score_summary, project_name, api_key):
    """
    Agent 5: Final Evaluator.
    Synthesizes the 4 specialist reports and the Python-calculated score into an
    executive explanation, strengths, weaknesses, and prioritized suggestions.
    """
    reports_json = json.dumps(agent_reports, indent=2)
    score_json = json.dumps(score_summary, indent=2)

    prompt = f"""
You are Agent 5: the Final Evaluator in a software evaluation pipeline.
You are given the structured JSON reports from 4 specialist agents (Requirements, Code Quality, Testing, Documentation) and the exact overall score calculated in Python.

STRICT RULES:
- DO NOT invent, change, or recalculate any numeric scores. Use ONLY the provided score_summary.
- DO NOT invent findings, files, or issues that are not supported by the 4 specialist agent reports.
- NEVER claim that code was executed or tests were run.
- Return valid JSON ONLY matching this exact schema:
{{
  "overall_explanation": "<clear 3-4 sentence executive summary explaining the overall score and project state>",
  "strengths": ["<key strength directly grounded in the 4 reports>"],
  "weaknesses": ["<key weakness directly grounded in the 4 reports>"],
  "prioritized_suggestions": [
    {{
      "priority": "High" | "Medium" | "Low",
      "title": "<short action title>",
      "reason": "<why this matters based on the agent reports>",
      "target_files": ["<filename from evidence if mentioned>"]
    }}
  ]
}}

PROJECT NAME: {project_name}

PYTHON-CALCULATED SCORE SUMMARY:
{score_json}

FOUR SPECIALIST AGENT REPORTS:
{reports_json}
"""
    raw = call_gemini(prompt, api_key)
    data = clean_and_parse_json(raw, "Final Evaluator Agent")

    def clean_list(val):
        if isinstance(val, list):
            return [str(x).strip() for x in val if str(x).strip()]
        return []

    prioritized = []
    for item in data.get("prioritized_suggestions", []):
        if isinstance(item, dict):
            prioritized.append({
                "priority": str(item.get("priority", "Medium")).strip(),
                "title": str(item.get("title", "Improvement")).strip(),
                "reason": str(item.get("reason", "")).strip(),
                "target_files": clean_list(item.get("target_files", [])),
            })

    return {
        "overall_explanation": str(data.get("overall_explanation", "")).strip(),
        "strengths": clean_list(data.get("strengths", [])),
        "weaknesses": clean_list(data.get("weaknesses", [])),
        "prioritized_suggestions": prioritized,
    }


def safe_pdf_text(text):
    """Convert any Unicode characters safely for built-in FPDF fonts."""
    if text is None:
        return ""
    replacements = {
        "\u2014": "-",
        "\u2013": "-",
        "\u2022": "*",
        "\u2018": "'",
        "\u2019": "'",
        "\u201c": '"',
        "\u201d": '"',
        "\u00d7": "x",
    }
    cleaned = str(text)
    for bad, good in replacements.items():
        cleaned = cleaned.replace(bad, good)
    return cleaned.encode("latin-1", "replace").decode("latin-1")


def generate_pdf_report(evaluation_data):
    """
    Generate a clean, structured multi-section PDF report from an evaluation result
    using fpdf2 (FPDF) without creating any custom Python classes.
    """
    pdf = FPDF()
    pdf.set_auto_page_break(auto=True, margin=15)
    pdf.add_page()

    # Header banner
    pdf.set_fill_color(15, 23, 42)
    pdf.rect(0, 0, 210, 34, style="F")
    pdf.set_text_color(255, 255, 255)
    pdf.set_font("Helvetica", "B", 18)
    pdf.set_xy(12, 9)
    pdf.cell(0, 8, safe_pdf_text("EvalForge AI - Project Evaluation Report"), ln=1)
    pdf.set_font("Helvetica", "", 10)
    pdf.set_x(12)
    project_name = evaluation_data.get("project_name", "Uploaded Project")
    evaluated_at = evaluation_data.get("evaluated_at", "")
    pdf.cell(0, 6, safe_pdf_text(f"Project: {project_name}   |   Evaluated: {evaluated_at}"), ln=1)

    pdf.ln(12)
    pdf.set_text_color(30, 41, 59)

    # Overall Score Summary Box
    score_summary = evaluation_data.get("score_summary", {})
    overall_score = score_summary.get("overall_score", 0)
    grade_band = score_summary.get("grade_band", "N/A")

    pdf.set_fill_color(241, 245, 249)
    pdf.set_font("Helvetica", "B", 14)
    pdf.cell(0, 10, safe_pdf_text(f"Overall Score: {overall_score} / 100  ({grade_band})"), ln=1, fill=True)
    pdf.set_font("Helvetica", "", 9)
    pdf.cell(
        0,
        6,
        safe_pdf_text("Formula: (Requirements x 0.30) + (Code Quality x 0.30) + (Testing x 0.20) + (Documentation x 0.20)"),
        ln=1,
    )
    pdf.set_font("Helvetica", "I", 9)
    pdf.set_text_color(100, 116, 139)
    pdf.cell(
        0,
        6,
        safe_pdf_text("Note: Based on static inspection of uploaded project files. Code was not executed and tests were not run."),
        ln=1,
    )
    pdf.ln(4)

    # Score Breakdown Table
    agents = evaluation_data.get("agents", {})
    contributions = score_summary.get("weighted_contributions", {})
    rows = [
        ("Requirements Agent", "30%", agents.get("requirements", {}).get("score", 0), contributions.get("requirements", 0)),
        ("Code Quality Agent", "30%", agents.get("code_quality", {}).get("score", 0), contributions.get("code_quality", 0)),
        ("Testing Agent", "20%", agents.get("testing", {}).get("score", 0), contributions.get("testing", 0)),
        ("Documentation Agent", "20%", agents.get("documentation", {}).get("score", 0), contributions.get("documentation", 0)),
    ]

    pdf.set_text_color(255, 255, 255)
    pdf.set_fill_color(59, 130, 246)
    pdf.set_font("Helvetica", "B", 10)
    pdf.cell(75, 8, "Specialist Agent", border=1, fill=True)
    pdf.cell(30, 8, "Weight", border=1, align="C", fill=True)
    pdf.cell(40, 8, "Raw Score", border=1, align="C", fill=True)
    pdf.cell(45, 8, "Weighted Points", border=1, align="C", fill=True, ln=1)

    pdf.set_text_color(30, 41, 59)
    pdf.set_font("Helvetica", "", 10)
    for name, weight, raw_sc, contrib in rows:
        pdf.cell(75, 7, safe_pdf_text(name), border=1)
        pdf.cell(30, 7, safe_pdf_text(weight), border=1, align="C")
        pdf.cell(40, 7, safe_pdf_text(f"{raw_sc} / 100"), border=1, align="C")
        pdf.cell(45, 7, safe_pdf_text(f"{contrib}"), border=1, align="C", ln=1)

    pdf.ln(6)

    # Final Evaluator Executive Summary
    final_eval = evaluation_data.get("final_evaluation", {})
    pdf.set_font("Helvetica", "B", 13)
    pdf.set_text_color(79, 70, 229)
    pdf.cell(0, 8, "Executive Summary (Final Evaluator Agent)", ln=1)
    pdf.set_text_color(30, 41, 59)
    pdf.set_font("Helvetica", "", 10)
    pdf.multi_cell(0, 5.5, safe_pdf_text(final_eval.get("overall_explanation", "")))
    pdf.ln(3)

    def write_bullet_section(title, items):
        if not items:
            return
        pdf.set_font("Helvetica", "B", 11)
        pdf.set_text_color(15, 23, 42)
        pdf.cell(0, 7, safe_pdf_text(title), ln=1)
        pdf.set_font("Helvetica", "", 9.5)
        pdf.set_text_color(51, 65, 85)
        for entry in items:
            pdf.multi_cell(0, 5, safe_pdf_text(f"  - {entry}"))
        pdf.ln(2)

    write_bullet_section("Key Strengths", final_eval.get("strengths", []))
    write_bullet_section("Key Weaknesses", final_eval.get("weaknesses", []))

    suggestions = final_eval.get("prioritized_suggestions", [])
    if suggestions:
        pdf.set_font("Helvetica", "B", 11)
        pdf.set_text_color(15, 23, 42)
        pdf.cell(0, 7, "Prioritized Improvement Plan", ln=1)
        pdf.set_font("Helvetica", "", 9.5)
        pdf.set_text_color(51, 65, 85)
        for item in suggestions:
            priority = item.get("priority", "Medium")
            title = item.get("title", "")
            reason = item.get("reason", "")
            targets = ", ".join(item.get("target_files", []))
            line = f"  [{priority}] {title}: {reason}"
            if targets:
                line += f" (Files: {targets})"
            pdf.multi_cell(0, 5, safe_pdf_text(line))
        pdf.ln(3)

    # Detailed Specialist Agent Sections
    for key, label in [
        ("requirements", "1. Requirements Agent"),
        ("code_quality", "2. Code Quality Agent"),
        ("testing", "3. Testing Agent"),
        ("documentation", "4. Documentation Agent"),
    ]:
        report = agents.get(key, {})
        pdf.set_font("Helvetica", "B", 12)
        pdf.set_text_color(59, 130, 246)
        pdf.cell(0, 8, safe_pdf_text(f"{label}  (Score: {report.get('score', 0)} / 100)"), ln=1)
        write_bullet_section("Findings", report.get("findings", []))
        write_bullet_section("Issues", report.get("issues", []))
        write_bullet_section("Evidence (Filenames)", report.get("evidence", []))
        write_bullet_section("Suggestions", report.get("suggestions", []))
        pdf.ln(2)

    return bytes(pdf.output())


# ------------------------- API ROUTES -------------------------


@app.get("/api/health")
def health_check():
    """Verify the backend is running and report if GEMINI_API_KEY is configured."""
    env_key, model_name = get_env_config()
    has_key = bool(env_key and env_key != "your_gemini_api_key_here")
    return {
        "status": "ok",
        "model": model_name,
        "has_env_api_key": has_key,
    }


@app.get("/api/status")
def get_evaluation_status():
    """Return current sequential pipeline progress for live UI timeline updates."""
    return current_status


@app.get("/api/evaluations")
def list_evaluations():
    """Return evaluation results stored in memory for the current session."""
    return {"evaluations": evaluation_history}


@app.get("/api/sample-zip")
def download_sample_project_zip():
    """
    Build a realistic small sample project ZIP in memory so users or viva
    examiners can test the entire 5-agent workflow with one click.
    """
    sample_files = {
        "README.md": (
            "# TaskPulse API\n\n"
            "A lightweight task-tracking REST API built with Python and FastAPI.\n\n"
            "## Features\n"
            "- Create and list tasks\n"
            "- Mark tasks complete\n"
            "- Basic priority tagging\n\n"
            "## Setup\n"
            "Run `pip install -r requirements.txt` and `uvicorn app:app --reload`.\n"
        ),
        "requirements.txt": "fastapi>=0.115.0\nuvicorn>=0.32.0\npytest>=8.0.0\n",
        "app.py": (
            'from fastapi import FastAPI, HTTPException\n\n'
            'app = FastAPI(title="TaskPulse")\n'
            'tasks_db = []\n\n'
            '@app.get("/tasks")\n'
            'def get_tasks():\n'
            '    return {"tasks": tasks_db}\n\n'
            '@app.post("/tasks")\n'
            'def create_task(title: str, priority: str = "medium"):\n'
            '    if not title.strip():\n'
            '        raise HTTPException(status_code=400, detail="Title cannot be empty")\n'
            '    new_task = {\n'
            '        "id": len(tasks_db) + 1,\n'
            '        "title": title.strip(),\n'
            '        "priority": priority,\n'
            '        "completed": False,\n'
            '    }\n'
            '    tasks_db.append(new_task)\n'
            '    return new_task\n\n'
            '@app.patch("/tasks/{task_id}/complete")\n'
            'def complete_task(task_id: int):\n'
            '    for task in tasks_db:\n'
            '        if task["id"] == task_id:\n'
            '            task["completed"] = True\n'
            '            return task\n'
            '    raise HTTPException(status_code=404, detail="Task not found")\n'
        ),
        "test_app.py": (
            "from fastapi.testclient import TestClient\n"
            "from app import app\n\n"
            "client = TestClient(app)\n\n"
            "def test_create_and_list_task():\n"
            '    res = client.post("/tasks?title=Study+for+viva&priority=high")\n'
            "    assert res.status_code == 200\n"
            '    assert res.json()["title"] == "Study for viva"\n'
            '    list_res = client.get("/tasks")\n'
            "    assert len(list_res.json()['tasks']) >= 1\n"
        ),
    }

    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", zipfile.ZIP_DEFLATED) as zf:
        for path, content in sample_files.items():
            zf.writestr(path, content)

    return Response(
        content=buffer.getvalue(),
        media_type="application/zip",
        headers={"Content-Disposition": 'attachment; filename="taskpulse-sample.zip"'},
    )


@app.post("/api/evaluate")
def evaluate_project(
    file: UploadFile = File(...),
    requirements: str = Form(""),
    api_key: str = Form(""),
):
    """
    Main evaluation endpoint (synchronous function so FastAPI runs it in a worker
    thread, keeping GET /api/status responsive for live progress polling):
    1. Reads uploaded ZIP files
    2. Runs Requirements Agent
    3. Runs Code Quality Agent
    4. Runs Testing Agent
    5. Runs Documentation Agent
    6. Computes weighted score in Python
    7. Runs Final Evaluator Agent
    """
    env_key, model_name = get_env_config()
    resolved_key = api_key.strip() or env_key
    if not resolved_key or resolved_key == "your_gemini_api_key_here":
        raise HTTPException(
            status_code=400,
            detail="Missing Gemini API key. Add GEMINI_API_KEY in backend/.env or enter your key in the UI.",
        )

    if not file.filename or not file.filename.lower().endswith(".zip"):
        raise HTTPException(status_code=400, detail="Please upload a valid .zip project file.")

    start_time = time.time()
    current_status["started_at"] = datetime.now(timezone.utc).isoformat()
    completed = []

    try:
        # Step 1: Read ZIP archive
        update_progress("extract", 1, "Reading and extracting uploaded ZIP files...", completed)
        zip_bytes = file.file.read()
        project_data = read_project_zip(zip_bytes)
        project_context = project_data["combined_context"]
        completed.append("extract")

        # Step 2: Agent 1 - Requirements Reviewer
        update_progress("requirements", 2, "Requirements Agent is checking feature implementation...", completed)
        req_report = run_requirements_agent(project_context, requirements, resolved_key)
        completed.append("requirements")

        # Step 3: Agent 2 - Code Quality Reviewer
        update_progress("code_quality", 3, "Code Quality Agent is inspecting code structure and bugs...", completed)
        qual_report = run_code_quality_agent(project_context, resolved_key)
        completed.append("code_quality")

        # Step 4: Agent 3 - Testing Reviewer
        update_progress("testing", 4, "Testing Agent is reviewing test cases and coverage...", completed)
        test_report = run_testing_agent(project_context, resolved_key)
        completed.append("testing")

        # Step 5: Agent 4 - Documentation Reviewer
        update_progress("documentation", 5, "Documentation Agent is reviewing README and comments...", completed)
        doc_report = run_documentation_agent(project_context, resolved_key)
        completed.append("documentation")

        # Calculate weighted score deterministically in Python
        score_summary = calculate_overall_score(
            req_report["score"],
            qual_report["score"],
            test_report["score"],
            doc_report["score"],
        )

        # Step 6: Agent 5 - Final Evaluator
        update_progress("final", 6, "Final Evaluator Agent is synthesizing the report...", completed)
        four_reports = {
            "requirements": req_report,
            "code_quality": qual_report,
            "testing": test_report,
            "documentation": doc_report,
        }
        final_eval = run_final_evaluator_agent(
            four_reports,
            score_summary,
            file.filename,
            resolved_key,
        )
        completed.append("final")

        duration_seconds = round(time.time() - start_time, 1)
        result = {
            "id": str(uuid.uuid4())[:8],
            "project_name": file.filename,
            "evaluated_at": datetime.now(timezone.utc).strftime("%Y-%m-%d %H:%M UTC"),
            "duration_seconds": duration_seconds,
            "model_used": model_name,
            "requirements_input": requirements.strip(),
            "file_stats": {
                "total_readable_files": project_data["total_readable_files"],
                "analyzed_file_count": project_data["analyzed_file_count"],
                "skipped_count": project_data["skipped_count"],
                "files": project_data["files"],
            },
            "score_summary": score_summary,
            "agents": four_reports,
            "final_evaluation": final_eval,
        }

        evaluation_history.insert(0, result)
        if len(evaluation_history) > 20:
            evaluation_history.pop()

        update_progress("completed", 6, "All 5 agents completed evaluation.", completed)
        return result

    except HTTPException as http_err:
        update_progress("error", 0, http_err.detail, completed)
        raise http_err
    except Exception as exc:
        update_progress("error", 0, f"Unexpected error: {str(exc)}", completed)
        raise HTTPException(status_code=500, detail=f"Evaluation failed: {str(exc)}")


@app.post("/api/report/pdf")
async def export_pdf_report(request: Request):
    """Accept an evaluation JSON payload and return a downloadable PDF report."""
    evaluation_data = await request.json()
    pdf_bytes = generate_pdf_report(evaluation_data)
    raw_name = str(evaluation_data.get("project_name", "project")).replace(".zip", "")
    safe_name = "".join(c if c.isalnum() or c in ("-", "_") else "_" for c in raw_name)
    return Response(
        content=pdf_bytes,
        media_type="application/pdf",
        headers={"Content-Disposition": f'attachment; filename="{safe_name}_evaluation_report.pdf"'},
    )

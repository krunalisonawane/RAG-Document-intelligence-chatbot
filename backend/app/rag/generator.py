from typing import Iterable, List, Optional

from langchain_core.messages import AIMessage, HumanMessage, SystemMessage

from app.core.config import get_settings
from app.core.exceptions import AppError
from app.rag.prompts import SYSTEM_PROMPT, format_context_block
from app.rag.retriever import RetrievedChunk

settings = get_settings()


class GeminiGenerator:
    """LangChain + Google Gemini answer generator with conversation history and streaming."""

    def __init__(self, model_name: Optional[str] = None, temperature: float = 0.2) -> None:
        self.model_name = model_name or settings.GEMINI_MODEL
        self.temperature = temperature

    def _build_client(self):
        if not settings.GEMINI_API_KEY or settings.GEMINI_API_KEY == "your-google-gemini-api-key":
            raise AppError(
                "GEMINI_API_KEY is not configured in backend/.env. Set a valid Google Gemini API key to generate AI answers.",
                status_code=503,
                code="gemini_not_configured",
            )
        from langchain_google_genai import ChatGoogleGenerativeAI

        return ChatGoogleGenerativeAI(
            model=self.model_name,
            temperature=self.temperature,
            google_api_key=settings.GEMINI_API_KEY,
        )

    def _build_messages(
        self,
        *,
        question: str,
        chunks: List[RetrievedChunk],
        history: Optional[List[dict]] = None,
        language_hint: Optional[str] = None,
    ) -> list:
        context_block = format_context_block(chunks)
        messages: list = [SystemMessage(content=SYSTEM_PROMPT)]
        if history:
            for item in history[-6:]:
                q = item.get("question", "")
                a = item.get("answer_text", "")
                if q:
                    messages.append(HumanMessage(content=q))
                if a:
                    messages.append(AIMessage(content=a))
        lang_note = f"\nPreferred response language: {language_hint}." if language_hint else ""
        user_prompt = (
            f"<context>\n{context_block}\n</context>\n\n"
            f"Question: {question}{lang_note}\n\n"
            "Provide a well-structured, strictly grounded answer with inline citations [1], [2], etc."
        )
        messages.append(HumanMessage(content=user_prompt))
        return messages

    @staticmethod
    def _extract_text(content: object) -> str:
        if isinstance(content, list):
            parts: List[str] = []
            for part in content:
                if isinstance(part, dict):
                    if part.get("type", "text") == "text" and isinstance(part.get("text"), str):
                        parts.append(part["text"])
                elif isinstance(part, str):
                    parts.append(part)
            return "".join(parts)
        return str(content or "")

    def generate(
        self,
        *,
        question: str,
        chunks: List[RetrievedChunk],
        history: Optional[List[dict]] = None,
        language_hint: Optional[str] = None,
    ) -> str:
        client = self._build_client()
        messages = self._build_messages(
            question=question,
            chunks=chunks,
            history=history,
            language_hint=language_hint,
        )
        response = client.invoke(messages)
        return self._extract_text(response.content).strip()

    def stream(
        self,
        *,
        question: str,
        chunks: List[RetrievedChunk],
        history: Optional[List[dict]] = None,
        language_hint: Optional[str] = None,
    ) -> Iterable[str]:
        client = self._build_client()
        messages = self._build_messages(
            question=question,
            chunks=chunks,
            history=history,
            language_hint=language_hint,
        )
        for chunk in client.stream(messages):
            text = self._extract_text(chunk.content)
            if text:
                yield text

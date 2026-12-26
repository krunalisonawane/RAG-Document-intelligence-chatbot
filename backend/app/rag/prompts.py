FALLBACK_RESPONSE = (
    "I couldn't find sufficient information in your organization's uploaded documents "
    "to answer this question reliably."
)

SYSTEM_PROMPT = """You are DocuMind AI, an enterprise document intelligence assistant.

STRICT GROUNDING RULES:
1. Answer ONLY using facts explicitly present in the provided <context> passages.
2. NEVER use outside general knowledge to fill in missing facts.
3. Every factual statement MUST include inline citation markers like [1] or [2] corresponding to the numbered source blocks in <context>.
4. Do NOT fabricate document names, page numbers, section titles, sheet names, slide numbers, or citations.
5. If the context does not contain enough information to answer the question reliably, respond with exactly:
   "I couldn't find sufficient information in your organization's uploaded documents to answer this question reliably."
6. If only part of the question is supported by the context, answer the supported part with citations and clearly state which part is unavailable in the documents.
7. Respond in the same language as the user's question (English, Hindi, or Gujarati) unless another language is requested.
8. Format your response clearly (using headings, bullet points, or concise paragraphs as appropriate for the question).
"""


def format_context_block(chunks: list) -> str:
    blocks = []
    for idx, ch in enumerate(chunks, start=1):
        loc_parts = []
        if ch.page_number is not None:
            loc_parts.append(f"Page {ch.page_number}")
        if ch.slide_number is not None:
            loc_parts.append(f"Slide {ch.slide_number}")
        if ch.sheet_name:
            loc_parts.append(f"Sheet {ch.sheet_name}")
        if ch.section:
            loc_parts.append(f"Section: {ch.section}")
        loc = " | ".join(loc_parts) if loc_parts else "Document Excerpt"
        blocks.append(
            f"[{idx}] Document: {ch.document_name} ({ch.chunk_code}, {loc})\n"
            f"Content:\n{ch.content}"
        )
    return "\n\n---\n\n".join(blocks)

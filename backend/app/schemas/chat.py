from datetime import datetime
from typing import List, Optional
from uuid import UUID

from pydantic import BaseModel, Field


class CitationItem(BaseModel):
    index: int
    document_id: UUID
    document_name: str
    chunk_id: UUID
    chunk_code: str
    page_number: Optional[int] = None
    section: Optional[str] = None
    sheet_name: Optional[str] = None
    slide_number: Optional[int] = None
    score: float = 0.0
    supporting_text: str


class ChatQueryRequest(BaseModel):
    question: str = Field(min_length=1, max_length=4000)
    conversation_id: Optional[UUID] = None
    category: Optional[str] = None
    language: Optional[str] = None


class ChatMessageResponse(BaseModel):
    id: UUID
    conversation_id: UUID
    question: str
    answer_text: str
    citations: List[CitationItem]
    verdict: str
    evidence_score: int
    rejection_reason: Optional[str] = None
    latency_seconds: float
    retrieval_seconds: float
    model_name: str
    user_vote: Optional[str] = None
    created_at: datetime


class ConversationSummaryResponse(BaseModel):
    id: UUID
    organization_id: UUID
    user_id: UUID
    user_name: Optional[str] = None
    title: str
    message_count: int
    is_shared: bool = False
    created_at: datetime
    updated_at: datetime


class ConversationDetailResponse(ConversationSummaryResponse):
    messages: List[ChatMessageResponse]


class ConversationRenameRequest(BaseModel):
    title: str = Field(min_length=1, max_length=255)


class ConversationShareRequest(BaseModel):
    share_scope: str = Field(default="organization", pattern="^(organization|user)$")
    shared_with_user_id: Optional[UUID] = None


class FeedbackRequest(BaseModel):
    vote: str = Field(pattern="^(up|down|clear)$")
    comment: Optional[str] = Field(default=None, max_length=1000)

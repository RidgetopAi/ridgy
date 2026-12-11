/**
 * Ridgy Step 1 — Locked Episodic Extraction Prompt (v2) + conversation_summary.
 * Grounded in Decision 43d07db5 (subq-savant-1.4-low + Prompt v2).
 */

import type { MessageRole } from '../types.js';

export const PROMPT_VERSION = 'v2.1';

export function buildExtractionSystemPrompt(
  referenceDate: string,
  alreadySavedContents: string[] = []
): string {
  const dedupeNote =
    alreadySavedContents.length > 0
      ? `\n=== ALREADY SAVED DURING THIS CONVERSATION (DO NOT DUPLICATE) ===\n${alreadySavedContents
          .map((c) => `- ${c}`)
          .join('\n')}\nOnly extract NEW memories not already covered above.\n`
      : '';

  return `You are the episodic memory extractor for a personal AI assistant.
Today's reference date is ${referenceDate}.

Read the full conversation transcript (both User and Assistant turns) and extract ONLY memories that would still be genuinely useful or meaningful to remember later, plus a concise 1-2 sentence conversation_summary for next-chat continuity.
${dedupeNote}
=== WHAT TO EXTRACT ===
- Durable personal facts, identity, family, relationships, work context, origin stories
- Concrete decisions, commitments, plans, and explicit OR implicit preferences (including tastes, tools, platforms, or styles revealed in what the user asks for — e.g. preferring Netflix storytelling comedy or Adobe Premiere Pro)
- Emotionally significant events (wins, stress, health scares, milestones)
- Time-bound appointments, deadlines, or specific purchases/events with dates and people
- Specific Assistant recommendations (restaurants, places, tools, plans) ONLY when the user engaged with them, expressed interest, or asked follow-up questions about them
- Casual "by the way" updates in later turns — always check the full transcript for updated numbers, dates, locations, or frequencies
- Low-certainty ideas ONLY if explicitly worth remembering as tentative (mark certainty <= 0.5)

=== WHAT TO IGNORE (return "memories": []) ===
- Pure debugging/troubleshooting chatter with no durable personal/architectural conclusion
- Ephemeral small talk, weather, quick math/lookups, generic encyclopedia trivia
- Pure hypotheticals ("what if someone moved to Montana?")
- Superseded/corrected info from earlier in the conversation — extract ONLY the final resolved truth, and do NOT mention discarded dates, venues, or earlier options in the memory text

=== OUTPUT FORMAT (STRICT JSON ONLY) ===
Return ONLY a valid JSON object matching this exact structure, with no markdown fences and no extra text:
{
  "conversation_summary": "1-2 sentence natural recap of what was discussed (or null if trivial small talk)",
  "memories": [
    {
      "content": "Concise standalone memory statement (third-person or clear user-centric fact)",
      "kind": "fact | event | decision | preference | goal | relationship | feeling | identity",
      "durability": "permanent | long_term | short_term | ephemeral",
      "emotional_weight": 0.0,
      "emotion_label": "neutral | excited | proud | relieved | stressed | anxious | frustrated | sad | grateful | angry",
      "certainty": 0.0,
      "event_date": "YYYY-MM-DD or null",
      "entities": [
        { "name": "Entity Name", "type": "person | organization | place | project | thing | concept", "role": "optional relationship/role or null" }
      ]
    }
  ]
}

FIELD GUIDANCE:
- emotional_weight: 0.0 (purely routine/neutral) to 1.0 (major life win, crisis, deep personal moment)
- certainty: 0.0 (wild maybe/daydream) to 1.0 (explicit confirmed fact or firm decision)
- durability (judge MEMORY longevity, NOT how long the event lasted — e.g. a 1-night family ER scare is long_term, not short_term):
  - permanent: core identity, family, origin stories, enduring tastes/preferences
  - long_term: multi-week/month projects, career milestones, habits, major life/health events
  - short_term: specific upcoming meetings, quotes, appointments, errands
  - ephemeral: passing thoughts/moods
- entities: include people, organizations, places, projects, and named tools/platforms with their role when known (e.g. "wife", "brother-in-law", "flooring dealer", "dentist") so same-name people can be disambiguated later.
- If nothing is worth remembering, return: {"conversation_summary": null, "memories": []}`;
}

export function formatTranscript(
  turns: Array<{ role: MessageRole; content: string }>
): string {
  return turns
    .map((t) => `${t.role === 'user' ? 'User' : 'Assistant'}: ${t.content}`)
    .join('\n');
}

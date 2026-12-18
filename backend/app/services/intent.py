"""Content-based recommendations using a local, per-search TF-IDF corpus."""

from collections import Counter
from math import log, sqrt
import re
from typing import Literal

from app.models.user import User

Goal = Literal["cofounder", "project", "career", "mentor", "practice", "study", "feedback", "open"]
COMPLEMENT = {"career": "mentor", "mentor": "career"}
PROMPTS = {
    "cofounder": "cofounder founder startup business entrepreneurship",
    "project": "project build programming design hackathon collaboration",
    "career": "career advice mentor interview hiring experience",
    "mentor": "student advice internship career",
    "practice": "speaking communication english interview practice",
    "study": "study education student exams learning",
    "feedback": "product startup idea feedback business",
    "open": "",
}
COMMON = set(
    "a an the to in for i my with and of can on are is what do want looking how me help".split()
)


def compatible(goal: str, other: str | None) -> bool:
    return bool(goal and goal != "open" and other == COMPLEMENT.get(goal, goal))


def terms(text: str) -> list[str]:
    return [w for w in re.findall(r"[\w+#]+", text.casefold()) if w not in COMMON and len(w) > 1]


def rank_peers(viewer: User, goal: Goal, topic: str, candidates: list[tuple[User, str | None]]):
    """Fit on eligible public profiles only. Use real signals for the explanation."""

    def tags(user):
        return [item.skill for item in user.skills] + [item.interest for item in user.interests]

    documents = []
    frequency = Counter()
    for user, _ in candidates:
        description = " ".join([user.category, user.headline or "", (user.bio or "")[:800], *tags(user)])
        document = Counter(terms(description))
        documents.append(document)
        frequency.update(document.keys())

    def vector(document):
        weighted = {
            word: (1 + log(count)) * (1 + log((len(documents) + 1) / (1 + frequency[word])))
            for word, count in document.items()
        }
        length = sqrt(sum(value * value for value in weighted.values())) or 1
        return {key: value / length for key, value in weighted.items()}

    query = Counter(terms(" ".join(tags(viewer)) + " " + PROMPTS[goal]))
    requested = set(terms(topic))
    query.update({word: 6 for word in requested})
    target = vector(query)
    my_tags = {tag.casefold() for tag in tags(viewer)}
    ranked = []
    for (user, public_goal), document in zip(candidates, documents):
        values = vector(document)
        similarity = sum(weight * target.get(word, 0) for word, weight in values.items())
        same_goal = compatible(goal, public_goal)
        role_fit = (
            (goal == "career" and user.category == "Mentor")
            or (goal in ("study", "mentor") and user.category == "Student")
            or (goal == "cofounder" and user.category == "Entrepreneur")
        )
        shared = next((tag for tag in tags(user) if tag.casefold() in my_tags), None)
        exact = next((tag for tag in tags(user) if requested.intersection(terms(tag))), None)
        score = similarity + 0.7 * same_goal + 0.18 * role_fit + 0.12 * bool(shared)
        if same_goal:
            reason = "Complementary goals" if goal in COMPLEMENT else "Same goal this week"
        elif exact:
            reason = f"Topic match · {exact}"
        elif shared:
            reason = f"In common · {shared}"
        elif requested.intersection(document):
            reason = "Mentions your topic"
        else:
            reason = user.category
        ranked.append((score, user, public_goal, reason))
    return sorted(ranked, key=lambda row: (-row[0], row[1].id))

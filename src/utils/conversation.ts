import type { UserProfile } from '../types/domain';

type Topics = Pick<UserProfile, 'skills' | 'interests'>;

function overlap(a: string[], b: string[]) {
  const normalized = new Set(b.map((tag) => tag.trim().toLowerCase()));
  return a.find((tag) => tag.trim() && normalized.has(tag.trim().toLowerCase()));
}

export function connectionReason(me: Topics, peer: Topics): string | undefined {
  const shared = overlap(me.interests, peer.interests);
  if (shared) return 'Shared interest · ' + shared;
  const learn = overlap(me.interests, peer.skills);
  if (learn) return 'Skilled in your interest · ' + learn;
  const teach = overlap(me.skills, peer.interests);
  if (teach) return 'Interested in your skill · ' + teach;
  const skill = overlap(me.skills, peer.skills);
  if (skill) return 'Shared skill · ' + skill;
}

export function conversationStarters(peer: Topics, topic: string): string[] {
  const subject = topic.trim();
  const specific =
    subject && !/^(open conversation|matched conversation|general|direct message)$/i.test(subject);
  const interest = peer.interests[0];
  const skill = peer.skills[0];
  return [
    specific
      ? 'What made you pick “' + subject + '” today?'
      : interest
        ? 'How did you get into ' + interest + '?'
        : 'What are you curious about lately?',
    skill ? 'What’s a project where you used ' + skill + '?' : 'What are you working on this week?',
  ];
}

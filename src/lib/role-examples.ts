/** Tasks to try on Home, for each kind of work (ids of `work-profiles.json`).
 * They only need the text in the box, or what a person pastes behind it. */
import type { PersonalProfile } from './personal';

export type ExampleTask = readonly [label: string, task: string];

export const EXAMPLE_GOALS: readonly ExampleTask[] = [
  [
    'Write some posts',
    'Write three short posts about our summer offer: one for Instagram, one for Facebook and one for LinkedIn.',
  ],
  [
    'Tidy a folder',
    'Look at the files in my Downloads folder and suggest which ones I can delete. Delete nothing.',
  ],
  [
    'Turn meeting notes into actions',
    'Turn meeting notes into action items and a follow-up email',
  ],
  [
    'Plan a video',
    'Turn my notes into a video outline, a shot list and a script for review.',
  ],
  [
    'Review a pull request',
    'Review a pull request with two agents and combine their findings into a checklist for me to approve.',
  ],
  [
    'Investigate a bug',
    'Reproduce a bug, identify the root cause and write a regression test. Ask me before applying the fix.',
  ],
];

const BY_ROLE: Record<string, readonly ExampleTask[]> = {
  developer: [
    [
      'Review a pull request',
      'Review a pull request with two agents and combine their findings into a checklist for me to approve.',
    ],
    [
      'Investigate a bug',
      'Reproduce a bug, identify the root cause and write a regression test. Ask me before applying the fix.',
    ],
    [
      'Explain an error',
      'Explain this error in plain words, name the most likely cause and tell me what to check first:\n\n',
    ],
    [
      'Write release notes',
      'Turn these commit messages into release notes that a customer understands:\n\n',
    ],
  ],
  techLead: [
    [
      'Weigh two options',
      'Compare these two technical options in a table: effort, risk, cost and how hard it is to go back. Then say which one you would choose:\n\n',
    ],
    [
      'Prepare a one-to-one',
      'Turn my notes about a team member into five open questions for our next one-to-one:\n\n',
    ],
    [
      'Review a pull request',
      'Review a pull request with two agents and combine their findings into a checklist for me to approve.',
    ],
  ],
  founder: [
    [
      'Prepare a decision',
      'Turn these notes into a one-page decision paper: the question, three options, what each costs and what you would choose:\n\n',
    ],
    [
      'Turn meeting notes into actions',
      'Turn meeting notes into action items and a follow-up email',
    ],
    [
      'Answer an investor',
      'Write a short, honest answer to this message from an investor. Promise nothing that is not in my notes:\n\n',
    ],
  ],
  product: [
    [
      'Sort customer feedback',
      'Group this customer feedback by problem, count how often each one comes up and quote one sentence for each:\n\n',
    ],
    [
      'Write a user story',
      'Turn this wish into a user story with clear acceptance criteria, and list the open questions:\n\n',
    ],
    [
      'Turn meeting notes into actions',
      'Turn meeting notes into action items and a follow-up email',
    ],
  ],
  creator: [
    [
      'Plan a video',
      'Turn my notes into a video outline, a shot list and a script for review.',
    ],
    [
      'Find a better title',
      'Suggest ten titles for this video. Keep them honest, under 60 characters, and say why each one works:\n\n',
    ],
    [
      'Write a description',
      'Write a video description with chapters from this script, and five fitting tags:\n\n',
    ],
  ],
  marketer: [
    [
      'Write some posts',
      'Write three short posts about our summer offer: one for Instagram, one for Facebook and one for LinkedIn.',
    ],
    [
      'Shorten an ad',
      'Write five versions of this ad with at most 90 characters each, and keep every fact:\n\n',
    ],
    [
      'Plan a newsletter',
      'Turn these points into a newsletter with a subject line, three short parts and one clear next step:\n\n',
    ],
  ],
  writer: [
    [
      'Edit a text',
      'Edit this text for clarity and rhythm. Keep my voice, and list every change with the reason:\n\n',
    ],
    [
      'Make it shorter',
      'Shorten this text to half its length without losing a fact:\n\n',
    ],
    [
      'Find the weak spots',
      'Read this text like a strict editor. Name the three weakest places and what is missing there:\n\n',
    ],
  ],
  researcher: [
    [
      'Sum up a paper',
      'Sum up this paper in five sentences: the question, the method, the result, the limits and what it means for my work:\n\n',
    ],
    [
      'Make study cards',
      'Turn these notes into 15 questions with short answers, from easy to hard:\n\n',
    ],
    [
      'Compare sources',
      'Compare what these texts say about the same question. Show in a table where they agree and where they do not:\n\n',
    ],
  ],
  analyst: [
    [
      'Explain some numbers',
      'Explain the three biggest changes in these numbers in plain words, and say what the numbers cannot tell:\n\n',
    ],
    [
      'Check a report',
      'Check whether the text of this report fits its numbers. List every difference with its place:\n\n',
    ],
    [
      'Write a formula',
      'Write a spreadsheet formula for this and explain each part of it:\n\n',
    ],
  ],
  designer: [
    [
      'Sharpen a brief',
      'Read this brief like a designer. List what is clear, what is missing and the five questions that I should ask the client:\n\n',
    ],
    [
      'Find image ideas',
      'Suggest five image ideas for this text, each with its subject, mood, colors and light:\n\n',
    ],
    [
      'Answer feedback',
      'Turn this feedback of a client into a list of changes, and write a friendly answer:\n\n',
    ],
  ],
  sales: [
    [
      'Prepare a call',
      'Turn these notes about a customer into a short plan for my call: the goal, three questions and what could stop the deal:\n\n',
    ],
    [
      'Follow up an offer',
      'Write a short, friendly mail to follow up on this offer. Promise no discount:\n\n',
    ],
    [
      'Answer a doubt',
      'A customer has this doubt. Write an honest answer that uses only the facts below:\n\n',
    ],
  ],
  support: [
    [
      'Answer a complaint',
      'Write a calm and friendly answer to this complaint. Use only the facts that I give, and promise nothing else:\n\n',
    ],
    [
      'Write a help text',
      'Turn this answer to a customer into a short help text with numbered steps:\n\n',
    ],
    [
      'Sort messages',
      'Sort these customer messages by how urgent they are, and say in one sentence what each one needs:\n\n',
    ],
  ],
  travel: [
    [
      'Answer a guest',
      'Write a friendly answer to a guest who asks for a late check-out. We can offer it until 13:00 for 20 euros.',
    ],
    [
      'Plan a day',
      'Plan a relaxed day for a family with two children in Ghent. Use a table with times, and leave room for breaks.',
    ],
    [
      'Translate for guests',
      'Translate this message to our guests into English, French and German, in the same friendly tone:\n\n',
    ],
  ],
  coach: [
    [
      'Plan a session',
      'Plan a 45-minute session for beginners with a warm-up, three exercises and an end. Say what each part is for.',
    ],
    [
      'Encourage somebody',
      'Write a short, honest message to a client who missed two sessions. No pressure:\n\n',
    ],
    [
      'Explain it simply',
      'Explain this to somebody who hears it for the first time, with one example from daily life:\n\n',
    ],
  ],
  localBusiness: [
    [
      'Answer a review',
      'Write a short and friendly answer to this review. Thank the person and go into what they say:\n\n',
    ],
    [
      'Write some posts',
      'Write three short posts about our offer of this week: one for Instagram, one for Facebook and one for a sign at the door.',
    ],
    [
      'Answer a customer',
      'Write an answer to this customer. Use only the facts that I give, and say what I still have to check:\n\n',
    ],
  ],
  operations: [
    [
      'Sum up a shift',
      'Turn these shift notes into a short report: output, downtime with causes, and open tasks with a name for each:\n\n',
    ],
    [
      'Write instructions',
      'Turn this description into clear instructions with numbered steps, and mark what is dangerous:\n\n',
    ],
    [
      'Explain some numbers',
      'Explain the three biggest changes in these numbers in plain words, and say what the numbers cannot tell:\n\n',
    ],
  ],
  other: EXAMPLE_GOALS.slice(0, 4),
};

/** Up to six tasks to try. Each kind of work gets its best ones first. */
export function exampleTasks(profile: PersonalProfile | null | undefined): ExampleTask[] {
  const lists = (profile?.roles ?? []).flatMap((id) => {
    const list = BY_ROLE[id];
    return list === undefined ? [] : [list];
  });
  if (lists.length === 0) return [...EXAMPLE_GOALS];
  const found: ExampleTask[] = [];
  const most = Math.max(...lists.map((list) => list.length));
  for (let at = 0; at < most; at += 1)
    for (const list of lists) {
      const task = list[at];
      if (task !== undefined && !found.some(([label]) => label === task[0]))
        found.push(task);
    }
  return found.slice(0, 6);
}

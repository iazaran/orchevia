/**
 * Tasks to try, for each kind of work (ids of `work-profiles.json`). On the
 * first screen and in Simple on Home, a ready example includes made-up text.
 * Other starters leave room for the person’s own text. `''` needs no text, and a task
 * without one needs something of the person, like a project.
 */
import { shown } from './language';
import type { PersonalProfile } from './personal';

export type ExampleTask = readonly [label: string, task: string, madeUp?: string];

/** What the person wrote for each first task, kept while they look around. */
export interface TaskDrafts {
  /** The task that is open, by its label. */
  at: string | null;
  texts: Record<string, string>;
}

export const NO_DRAFTS: TaskDrafts = { at: null, texts: {} };

export const EXAMPLE_GOALS: readonly ExampleTask[] = [
  [
    'Write some posts',
    'Write three short posts about our summer offer: one for Instagram, one for Facebook and one for LinkedIn.',
    '',
  ],
  [
    'Tidy a folder',
    'Look at the files in my Downloads folder and suggest which ones I can delete. Delete nothing.',
  ],
  [
    'Turn meeting notes into actions',
    'Turn meeting notes into action items and a follow-up email',
    'Meeting about the summer fair, Tuesday.\n- Anna asks three caterers for prices, by Friday\n- The hall holds 180 people, we expect 210. Nobody knows yet what to do\n- Tom prints the flyers once the date is sure\n- The city needs our form two weeks before',
  ],
  [
    'Plan a video',
    'Turn my notes into a video outline, a shot list and a script for review.',
    'How I grew tomatoes on a balcony. Five plants, two died in May because of the wind. Cheap pots worked as well as the expensive ones. Surprise: 11 kilos in the end. People always ask how often I water them.',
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
      "TypeError: Cannot read properties of undefined (reading 'email')\n    at sendInvoice (invoice.js:42:27)\n    at async processOrders (orders.js:88:5)",
    ],
    [
      'Write release notes',
      'Turn these commit messages into release notes that a customer understands:\n\n',
      'fix: totals were wrong when a line had no tax\nfeat: export the list of customers as a spreadsheet\nchore: update the build tools\nfix: the app did not start without internet',
    ],
  ],
  techLead: [
    [
      'Weigh two options',
      'Compare these two technical options in a table: effort, risk, cost and how hard it is to go back. Then say which one you would choose:\n\n',
      'Option A: keep our own login. Three days to add two-factor sign-in, and we keep fixing it ourselves.\nOption B: use a sign-in service. One week to move 4200 accounts, about 90 euros a month, hard to leave later.',
    ],
    [
      'Prepare a one-to-one',
      'Turn my notes about a team member into five open questions for our next one-to-one:\n\n',
      'Sam delivered the new search on time. Quiet in the last three meetings. Wanted to learn more about databases in spring. On holiday from the 12th.',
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
      'We need more room. Our lease ends in April. The place next door costs 2400 a month, we pay 1700 now. Two people would like to work from home more. Moving costs about 6000.',
    ],
    [
      'Turn meeting notes into actions',
      'Turn meeting notes into action items and a follow-up email',
      'Meeting about the summer fair, Tuesday.\n- Anna asks three caterers for prices, by Friday\n- The hall holds 180 people, we expect 210. Nobody knows yet what to do\n- Tom prints the flyers once the date is sure\n- The city needs our form two weeks before',
    ],
    [
      'Answer an investor',
      'Write a short, honest answer to this message from an investor. Promise nothing that is not in my notes:\n\n',
      'Message: How is the growth this quarter, and when will you be profitable?\nMy notes: 38 new customers, 9 left. Income up 12 %. We spend more than we earn, enough money until next November.',
    ],
  ],
  product: [
    [
      'Sort customer feedback',
      'Group this customer feedback by problem, count how often each one comes up and quote one sentence for each:\n\n',
      '- I never find my old invoices\n- Great tool, but the search is slow\n- Where can I see what I paid last year?\n- It logged me out twice today\n- Search takes ages with many customers',
    ],
    [
      'Write a user story',
      'Turn this wish into a user story with clear acceptance criteria, and list the open questions:\n\n',
      'People should be able to share a list with somebody who has no account, but only for a week, and they want to see whether it was opened.',
    ],
    [
      'Turn meeting notes into actions',
      'Turn meeting notes into action items and a follow-up email',
      'Meeting about the summer fair, Tuesday.\n- Anna asks three caterers for prices, by Friday\n- The hall holds 180 people, we expect 210. Nobody knows yet what to do\n- Tom prints the flyers once the date is sure\n- The city needs our form two weeks before',
    ],
  ],
  creator: [
    [
      'Plan a video',
      'Turn my notes into a video outline, a shot list and a script for review.',
      'How I grew tomatoes on a balcony. Five plants, two died in May because of the wind. Cheap pots worked as well as the expensive ones. Surprise: 11 kilos in the end. People always ask how often I water them.',
    ],
    [
      'Find a better title',
      'Suggest ten titles for this video. Keep them honest, under 60 characters, and say why each one works:\n\n',
      'A video about repairing an old bicycle that stood in a garden for ten years. It cost 40 euros and one weekend. The hardest part was the rusty chain.',
    ],
    [
      'Write a description',
      'Write a video description with chapters from this script, and five fitting tags:\n\n',
      '0:00 Why I sold my car. 1:30 What a week with a cargo bike looks like. 4:10 Rain, hills and shopping. 7:45 What it costs in a year. 9:20 Would I do it again?',
    ],
  ],
  marketer: [
    [
      'Write some posts',
      'Write three short posts about our summer offer: one for Instagram, one for Facebook and one for LinkedIn.',
      '',
    ],
    [
      'Shorten an ad',
      'Write five versions of this ad with at most 90 characters each, and keep every fact:\n\n',
      'Our bakery now opens at six in the morning, from Monday to Saturday. Come in for fresh bread, warm croissants and coffee, and until the end of the month every second coffee is free.',
    ],
    [
      'Plan a newsletter',
      'Turn these points into a newsletter with a subject line, three short parts and one clear next step:\n\n',
      '- New opening hours from March: Thursday until 20:00\n- Workshop on Saturday the 14th, 12 places, 35 euros\n- Lena is new in the team',
    ],
  ],
  writer: [
    [
      'Edit a text',
      'Edit this text for clarity and rhythm. Keep my voice, and list every change with the reason:\n\n',
      'The house was old, very old in fact, and it stood on a hill that was high above the village, where it could be seen from everywhere by everyone who looked up, which people did often, because they were afraid of it.',
    ],
    [
      'Make it shorter',
      'Shorten this text to half its length without losing a fact:\n\n',
      'We are writing to inform you that, due to works on the water pipes in your street, there will unfortunately be no water in your building on Wednesday the 9th between 8 and 12 in the morning. We kindly ask you to fill a few bottles beforehand, and we apologize for any inconvenience that this may cause.',
    ],
    [
      'Find the weak spots',
      'Read this text like a strict editor. Name the three weakest places and what is missing there:\n\n',
      'Everybody should work four days a week. People are happier with more free time. A company in Iceland tried it and it worked. So there is no reason not to do it everywhere.',
    ],
  ],
  researcher: [
    [
      'Sum up a paper',
      'Sum up this paper in five sentences: the question, the method, the result, the limits and what it means for my work:\n\n',
      'We asked 214 nurses in three hospitals to write down their breaks for four weeks. Nurses with two short breaks made 18 % fewer mistakes in their notes than nurses with one long break. We could not measure how busy each day was, and all hospitals were in one city.',
    ],
    [
      'Make study cards',
      'Turn these notes into 15 questions with short answers, from easy to hard:\n\n',
      'Photosynthesis: plants make sugar from light, water and carbon dioxide. It happens in the chloroplasts. Oxygen is left over. Most of the light that is used is red and blue, so leaves look green.',
    ],
    [
      'Compare sources',
      'Compare what these texts say about the same question. Show in a table where they agree and where they do not:\n\n',
      'Text 1: The bridge was closed in 2019 because of rust. The repair costs 4 million.\nText 2: Since the closing in 2020 the shops earn less. The city speaks of 7 million for the repair.',
    ],
  ],
  analyst: [
    [
      'Explain some numbers',
      'Explain the three biggest changes in these numbers in plain words, and say what the numbers cannot tell:\n\n',
      'Month, orders, returns, visitors\nSeptember, 410, 21, 9800\nOctober, 455, 24, 10100\nNovember, 640, 71, 10400',
    ],
    [
      'Check a report',
      'Check whether the text of this report fits its numbers. List every difference with its place:\n\n',
      'Text: Sales grew by a quarter to 125000 euros, and all three shops did better.\nNumbers: last year 104000. This year 125000. North 40000 to 52000. Center 38000 to 47000. South 26000 to 26000.',
    ],
    [
      'Write a formula',
      'Write a spreadsheet formula for this and explain each part of it:\n\n',
      'In column B are dates and in column C amounts. Add up the amounts of this month, but only when column D says "paid".',
    ],
  ],
  designer: [
    [
      'Sharpen a brief',
      'Read this brief like a designer. List what is clear, what is missing and the five questions that I should ask the client:\n\n',
      'We need a fresh logo for our dental practice. Modern but friendly, not blue like everyone. For the website and the window. It should be ready soon.',
    ],
    [
      'Find image ideas',
      'Suggest five image ideas for this text, each with its subject, mood, colors and light:\n\n',
      'Our small hotel by the sea opens again in March. Eleven rooms, a fire place, long walks, no televisions.',
    ],
    [
      'Answer feedback',
      'Turn this feedback of a client into a list of changes, and write a friendly answer:\n\n',
      'I like it, but can the logo be bigger? And the green feels cold. My partner misses the phone number at the top. Otherwise super!',
    ],
  ],
  sales: [
    [
      'Prepare a call',
      'Turn these notes about a customer into a short plan for my call: the goal, three questions and what could stop the deal:\n\n',
      'Garden center with 14 people. Uses paper for the work plans. The owner decides, her son likes computers. Looked at another product last year and found it too expensive. The season starts in March.',
    ],
    [
      'Follow up an offer',
      'Write a short, friendly mail to follow up on this offer. Promise no discount:\n\n',
      'Offer from the 3rd for 20 office chairs, 189 euros each, delivery in two weeks. Mr. Peeters wanted to ask his colleague. No answer since then.',
    ],
    [
      'Answer a doubt',
      'A customer has this doubt. Write an honest answer that uses only the facts below:\n\n',
      'Doubt: You are a small company. What happens if you stop?\nFacts: eleven years in business, six people, every customer can download all data at any time.',
    ],
  ],
  support: [
    [
      'Answer a complaint',
      'Write a calm and friendly answer to this complaint. Use only the facts that I give, and promise nothing else:\n\n',
      'Complaint: My parcel is late for the second time and nobody answers. I want my money back!\nFacts: sent on Monday, stuck at the parcel service since Wednesday. We can send a new one today or pay back.',
    ],
    [
      'Write a help text',
      'Turn this answer to a customer into a short help text with numbered steps:\n\n',
      'Hi Maria, you find it under your picture at the top right, then Settings, then Mail. Switch off "Weekly news" and press Save. The other mails about your orders still come.',
    ],
    [
      'Sort messages',
      'Sort these customer messages by how urgent they are, and say in one sentence what each one needs:\n\n',
      '1. The door code does not work and we stand outside with two children\n2. Can I get an invoice for March?\n3. Love the new colors!\n4. I was charged twice this morning',
    ],
  ],
  travel: [
    [
      'Answer a guest',
      'Write a friendly answer to a guest who asks for a late check-out. We can offer it until 13:00 for 20 euros.',
      '',
    ],
    [
      'Plan a day',
      'Plan a relaxed day for a family with two children in Ghent. Use a table with times, and leave room for breaks.',
      '',
    ],
    [
      'Translate for guests',
      'Translate this message to our guests into English, French and German, in the same friendly tone:\n\n',
      'Dear guests, breakfast is from 7:30 to 10:30. On Sunday the street is closed because of the market. Please park behind the church, it is free.',
    ],
  ],
  coach: [
    [
      'Plan a session',
      'Plan a 45-minute session for beginners with a warm-up, three exercises and an end. Say what each part is for.',
      '',
    ],
    [
      'Encourage somebody',
      'Write a short, honest message to a client who missed two sessions. No pressure:\n\n',
      'Karim wanted to train twice a week to run 10 kilometers in May. The first month went well. Then a new job started.',
    ],
    [
      'Explain it simply',
      'Explain this to somebody who hears it for the first time, with one example from daily life:\n\n',
      'Compound interest means that you also get interest on the interest of the years before.',
    ],
  ],
  localBusiness: [
    [
      'Answer a review',
      'Write a short and friendly answer to this review. Thank the person and go into what they say:\n\n',
      'Three stars. The soup was wonderful and the waiter very kind, but we waited 50 minutes for the main dish, and the music was too loud to talk.',
    ],
    [
      'Write some posts',
      'Write three short posts about our offer of this week: one for Instagram, one for Facebook and one for a sign at the door.',
      '',
    ],
    [
      'Answer a customer',
      'Write an answer to this customer. Use only the facts that I give, and say what I still have to check:\n\n',
      'Customer: Do you have the blue vase in large, and can you send it to France before the 20th?\nFacts: large is there twice, 64 euros. Sending to France costs 14 euros and takes 4 to 6 days.',
    ],
  ],
  hospitality: [
    [
      'Answer a guest',
      'Write a friendly answer to a guest who asks for a late check-out. We can offer it until 13:00 for 20 euros.',
      '',
    ],
    [
      'Answer a review',
      'Write a short and friendly answer to this review. Thank the guest and go into what they say:\n\n',
      'Four stars. Lovely old house and the best breakfast in years. The room to the street was loud at night, and the shower took a long time to get warm.',
    ],
    [
      'Translate for guests',
      'Translate this message to our guests into English, French and German, in the same friendly tone:\n\n',
      'Dear guests, breakfast is from 7:30 to 10:30. On Sunday the street is closed because of the market. Please park behind the church, it is free.',
    ],
  ],
  accounting: [
    [
      'Write a reminder',
      'Write a friendly first reminder for this open invoice. Use only these facts:\n\n',
      'Invoice 2041 of 3 March, 1180 euros, was due on 2 April. Customer: garden center Verhulst. Good customer for six years, always paid before.',
    ],
    [
      'Sort some costs',
      'Put these costs in a table with date, shop, amount and kind of cost. Mark what you are not sure about, and guess nothing:\n\n',
      '4 May train to Lyon 86\n4 May lunch with customer 41\n5 May printer paper 24\n6 May hotel 2 nights 214\n6 May "Miller" 60',
    ],
    [
      'Explain some numbers',
      'Explain the three biggest changes in these numbers in plain words, and say what the numbers cannot tell:\n\n',
      'Quarter, income, wages, rent, material\nFirst, 84000, 41000, 6300, 19500\nSecond, 91500, 41200, 6300, 27800',
    ],
  ],
  office: [
    [
      'Turn notes into a mail',
      'Turn these notes into a short, clear mail with one request at the end:\n\n',
      'Meeting room is painted on Thursday and Friday. All meetings go to the second floor. Please take your things out by Wednesday 17:00.',
    ],
    [
      'Turn meeting notes into actions',
      'Turn meeting notes into action items and a follow-up email',
      'Meeting about the summer fair, Tuesday.\n- Anna asks three caterers for prices, by Friday\n- The hall holds 180 people, we expect 210. Nobody knows yet what to do\n- Tom prints the flyers once the date is sure\n- The city needs our form two weeks before',
    ],
    [
      'Find a date',
      'Find the dates and times that work for everybody, and write an invitation for the best one:\n\n',
      'Mia: Monday all day, Wednesday until 12\nJo: not on Monday, Wednesday from 10, Friday\nAli: Wednesday morning or Friday after 14',
    ],
  ],
  hr: [
    [
      'Write a vacancy',
      'Turn these notes into a clear vacancy in simple words. Use only what is there, and list what is still missing:\n\n',
      'Baker, 32 hours, starts at 5 in the morning, four days. Team of six. Experience is nice but we also teach. Free bread, bike allowance. From September.',
    ],
    [
      'Prepare an interview',
      'Write six open questions for a job interview that fit this job. Ask nothing about private life:\n\n',
      'Reception of a dental practice. Friendly on the phone, calm when it is busy, plans appointments for three dentists.',
    ],
    [
      'Welcome a new colleague',
      'Write a warm welcome message with a plan for the first day:\n\n',
      'Noor starts on Monday at 9:00. Laptop is ready. Lunch with the team at 12:30. Sven shows the warehouse at 14:00.',
    ],
  ],
  operations: [
    [
      'Sum up a shift',
      'Turn these shift notes into a short report: output, downtime with causes, and open tasks with a name for each:\n\n',
      'Early shift. 1240 pieces, planned 1300. Line 2 stood still from 9:10 to 9:45, sensor. New roll of foil was missing, Ben fetched it. Sensor must be replaced, spare part ordered? The floor at door 4 is wet.',
    ],
    [
      'Write instructions',
      'Turn this description into clear instructions with numbered steps, and mark what is dangerous:\n\n',
      'To clean the cutter you switch it off and pull the plug, wait until the blade stands still, take off the cover, wipe the blade from the back to the front with the thick gloves, and then everything back again.',
    ],
    [
      'Explain some numbers',
      'Explain the three biggest changes in these numbers in plain words, and say what the numbers cannot tell:\n\n',
      'Month, orders, returns, visitors\nSeptember, 410, 21, 9800\nOctober, 455, 24, 10100\nNovember, 640, 71, 10400',
    ],
  ],
  other: EXAMPLE_GOALS.slice(0, 4),
};

/** Tasks that work at once, with a made-up text where they need one. */
export const firstTasks = (
  profile: PersonalProfile | null,
): { label: string; task: string; instruction: string }[] =>
  exampleTasks(profile)
    .filter(([, , madeUp]) => madeUp !== undefined)
    .slice(0, 4)
    .map(([label, task, madeUp = '']) => ({
      label,
      instruction: shown(task.trimEnd()),
      // The person changes this text, so it is in their language from the start.
      task: `${shown(task.trimEnd())}${
        madeUp === '' ? '' : `${task.endsWith('\n\n') ? '' : ':'}\n\n${shown(madeUp)}`
      }`,
    }));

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

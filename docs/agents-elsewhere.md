# Use an agent from another system

Since 1.2.0 a step can ask an agent that you already have somewhere else: one that you made in Dify,
n8n, Flowise, Langflow or Mistral, or any agent that speaks A2A, an open way for agents to talk to
each other. So one workflow can use Claude Code for one step, a model on your computer for the next
and the agent of your booking system for the last one.

## Connect it

Choose **Settings → AI agents → AI services → Connect an AI**, then one under **Agents of another
system**.

| Agent                        | What you enter                                                                                                                                     |
| ---------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| **An agent that speaks A2A** | The address of its site. Choose **Look it up**: Orchevia reads its card, which says who it is and what it can do. The agent gets no task from that |
| **Mistral agent**            | A key of Mistral, then the agent from the list                                                                                                     |
| **Dify**                     | The address of the API, such as `https://api.dify.ai/v1`, and the key of the app                                                                   |
| **n8n**                      | The chat address that the Chat Trigger of the workflow shows. For a chat with a name and a password, save both as one key: `name:password`         |
| **Flowise**                  | The address of the flow, with `/api/v1/prediction/` in it, and a key if the flow asks for one                                                      |
| **Langflow**                 | The address of the flow, with `/api/v1/run/` in it, and a key                                                                                      |

Keys go to the password store of your computer and only to the sites that you allow. See
[saved keys](./steps-without-ai.md#keys).

Then choose the agent in an AI step, like any other AI. It does not get a kind of work by itself, so
no other workflow starts to use it.

## What it gets, and what comes back

- It gets the text of the step with the values filled in, and nothing else: no files, no folder, no
  apps of Orchevia. Put a file into the text when it needs one.
- Its answer is the result of the step. When it names a file, the result has the name and the
  address. Orchevia does not open that address.
- Half an answer is no answer. When the connection breaks off, the answer ends in the middle or a part
  of it cannot be read, the step does not go on with the rest. The run stops and says that the agent
  may have done its work all the same, so look there first.
- A question of an A2A agent comes to you in Runs and in your Inbox, when the step may ask you
  questions. Without that, the step fails and shows the question.
- When you stop the step, Orchevia also tells an A2A agent to stop.

## When it can change things

Orchevia holds its own steps back in a rehearsal and writes down what they change. It cannot look
into another system. So you say what the agent does there:

- **It can change things** (the start). Each task stands under **Sent and changed**. When an answer
  gets lost, the run stops and says so: look in the other system before you run the step again. It is
  never repeated without your yes, also when the step may try several times. A rehearsal only shows
  the task.
- **It only answers.** Orchevia believes you, and treats it like any AI that only writes.

Such an agent never writes drafts of workflows, repairs or summaries, and does not check the answers
of other AIs. Orchevia asks for these without you, and could not hold it back.

## What may leave your computer

The text goes to the site of the agent, also when it runs on your own computer: nobody can see where
it sends the text next. So a workflow with **Nothing leaves this computer** refuses it. **Hide
personal data first** works as with an AI service.

An A2A card can say that the messages go to another site. You see that site when you look the agent
up. When it changes later, Orchevia sends nothing until you have looked it up again. A card from the
internet can never lead to an address in your own network.

## What does not work yet

- A2A 1.0 (JSON-RPC and HTTP) and 0.3 (JSON-RPC) work. gRPC does not.
- Keys in a header work. Signing in through a browser, with a certificate or with a key in the
  address does not.
- Each step begins a new talk with the agent.
- These connections were built from the public documentation and tested with stand-ins, not with a
  real account of each system.

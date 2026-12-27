// A mini-swe-agent style loop: the model works in one linear conversation, ends each turn with
// either one command or its final answer, and reads each command's output as the next message.

/** One conversation with a model; `close` ends it, including a reply still in flight. */
export type Conversation = { close: () => void; send: (text: string) => Promise<string> };

const FINAL = 'FINAL ANSWER';
const finalLine = new RegExp(`^${FINAL}[ \\t]*$`, 'm');

const howToReply = (hasCommands: boolean) =>
  hasCommands
    ? `\n\n## How to reply\n\nEnd every message with exactly one of these:\n- A last line \`COMMAND: <command>\` to run one command. Codophon replies with its output.\n- A line containing only \`${FINAL}\`, then your answer, once you are done.`
    : `\n\n## How to reply\n\nWrite a line containing only \`${FINAL}\`, then your answer.`;

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error));

/**
 * The one action a reply ends with: everything after the first `FINAL ANSWER` line, or a
 * `COMMAND:` last line. A reply with both, or with a command anywhere else, has none.
 */
const readAction = (reply: string) => {
  const finalAt = reply.search(finalLine);
  const before = finalAt === -1 ? reply.trimEnd() : reply.slice(0, finalAt);
  const commands = before.match(/^COMMAND:.*$/gm) ?? [];
  if (finalAt !== -1) {
    return commands.length ? {} : { answer: reply.slice(finalAt).replace(finalLine, '').trim() };
  }
  const command = commands.length === 1 && before.endsWith(commands[0]) ? commands[0] : '';
  return { command: command.slice('COMMAND:'.length).trim() };
};

/**
 * Runs the loop and returns what `readAnswer` makes of the final answer. An answer that
 * `readAnswer` rejects, or a reply that breaks the protocol, goes back to the model to fix.
 * The deadline holds even when the conversation or a command ignores being closed.
 */
export const runAgentLoop = async <T>({
  commands,
  conversation,
  maxSteps = 20,
  prompt,
  readAnswer,
  timeoutMessage,
  timeoutMs,
}: {
  commands?: (command: string) => Promise<string>;
  conversation: Conversation;
  maxSteps?: number;
  prompt: string;
  readAnswer: (answer: string) => T;
  timeoutMessage: string;
  timeoutMs: number;
}): Promise<T> => {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
  });
  const beforeDeadline = <V>(work: Promise<V>) => Promise.race([work, deadline]);
  let message = `${prompt}${howToReply(Boolean(commands))}`;
  let problem = `The agent did not finish within ${maxSteps} steps.`;
  try {
    for (let step = 0; step < maxSteps; step += 1) {
      const { answer, command } = readAction(await beforeDeadline(conversation.send(message)));
      if (answer !== undefined) {
        try {
          return readAnswer(answer);
        } catch (error) {
          problem = errorMessage(error);
          message = `Your answer could not be used: ${problem} Reply with ${FINAL} and the corrected answer.`;
          continue;
        }
      }
      message =
        commands && command
          ? await beforeDeadline(
              commands(command).catch((error) => `The command failed: ${errorMessage(error)}`),
            )
          : `Your reply did not follow the format.${howToReply(Boolean(commands))}`;
    }
    throw new Error(problem);
  } finally {
    clearTimeout(timer);
    conversation.close();
  }
};

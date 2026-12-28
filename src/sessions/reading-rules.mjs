// What a session that only reads may do. The list names what it may use: whatever is not on it could write.

// Tools of Claude Code and of Codex that read, plan or pass work to a helper. The calls of a helper come here as well.
const TOOLS = new Set([
  "Read", "Grep", "Glob", "LS", "LSP", "NotebookRead", "ToolSearch", "WebFetch", "WebSearch", "Skill", "StructuredOutput",
  "Agent", "Task", "TaskOutput", "TaskStop", "TaskCreate", "TaskUpdate", "TaskGet", "TaskList", "TodoWrite", "SendMessage",
  "update_plan", "view_image", "tool_search", "list_mcp_resources", "list_mcp_resource_templates", "read_mcp_resource",
]);
// Codex joins the namespace of these tools to their name, as in `multi_agent_v1wait_agent`.
const HELPERS = /^(?:(?:collaboration|multi_agent_v\d+)[._]*)?(?:spawn_agent|wait|wait_agent|send_input|send_message|followup_task|close_agent|resume_agent|interrupt_agent|list_agents|list_agent_models)$/;
const SUBMIT = /^mcp__t3[-_]code__t3_submit_output$/;

// The simple commands of a shell line, each as its words after quotes and escapes; a text says why it is not followed.
// Nothing is expanded here, so whatever a shell would expand, substitute or redirect is refused.
const QUIET = /^(?:2>&1|[12]?> ?\/dev\/null)(?=[\s|;&]|$)/;
const ESCAPED = "$`\"\\\n";
const commandsIn = (line) => {
  const commands = [[]];
  let word = null;
  const add = (part) => { word = (word ?? "") + part; };
  const end = () => { if (word !== null) commands.at(-1).push(word); word = null; };
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    const quiet = word === null && QUIET.exec(line.slice(i))?.[0];
    if (quiet) i += quiet.length - 1;
    else if (c === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) return "an open quote";
      add(line.slice(i + 1, close));
      i = close;
    } else if (c === '"') {
      add("");
      for (i++; line[i] !== '"'; i++) {
        if (i >= line.length) return "an open quote";
        if (line[i] === "$" || line[i] === "`") return "an expansion";
        if (line[i] === "\\" && ESCAPED.includes(line[i + 1])) i++;
        add(line[i] ?? "");
      }
    } else if (c === "\\") {
      if (line[++i] !== "\n") add(line[i] ?? "");
    } else if (/[\n;]/.test(c) || line.startsWith("&&", i) || c === "|") {
      if (c === "&" || line.startsWith("||", i)) i++;
      end();
      commands.push([]);
    } else if (/\s/.test(c)) end();
    else if (/[$`(){}<>&*?[\]]/.test(c) || (c === "#" && word === null)) return `an unquoted ${c}`;
    else add(c);
  }
  end();
  return commands.filter((words) => words.length);
};

const plain = () => true;
const without = (...options) => (args) => !args.some((arg) => options.some((option) => arg === option || arg.startsWith(`${option}=`)));
// Git takes a long option by any clear beginning of its name.
const begins = (arg, option) => {
  const [name] = arg.split("=");
  return name.length > 2 && option.startsWith(name);
};
const GIT_WRITES = ["--output", "--ext-diff", "--open-files-in-pager"];
// A name after these options is a pattern or a commit. Without one of them it would be a branch or a tag to make.
const LISTS = ["--list", "-l", "--contains", "--no-contains", "--merged", "--no-merged", "--points-at"];
const SHOWN = [...LISTS, "--show-current", "--all", "-a", "--remotes", "-r", "--verbose", "-v", "-vv", "--sort", "--format"];
const listed = (args) => {
  const options = args.filter((arg) => arg.startsWith("-")).map((arg) => arg.split("=")[0]);
  return options.every((option) => SHOWN.includes(option)) &&
    (options.length === args.length || options.some((option) => LISTS.includes(option)));
};
const GIT = {
  ...Object.fromEntries(["blame", "cat-file", "describe", "diff", "diff-tree", "for-each-ref", "log", "ls-files", "ls-tree", "merge-base",
    "name-rev", "rev-list", "rev-parse", "shortlog", "show", "show-ref", "status"].map((name) => [name, plain])),
  grep: (args) => !args.some((arg) => /^-[^-]*O/.test(arg)),
  branch: listed, tag: listed,
  worktree: ([verb]) => verb === "list", stash: ([verb]) => ["list", "show"].includes(verb),
};
const git = (words) => {
  let args = words;
  while (args[0] === "--no-pager" || args[0] === "-C") args = args.slice(args[0] === "-C" ? 2 : 1);
  const [name, ...rest] = args;
  return Object.hasOwn(GIT, name) && !rest.some((arg) => GIT_WRITES.some((option) => begins(arg, option))) && GIT[name](rest);
};
const T3 = /^(?:workflow (?:show|list|store list)|thread show)(?: |$)/;
const PRINTED_LINES = /^\d+(?:,(?:\d+|\$))?p$/;
// A command that takes an output file, or a program to run, is here with what it may not be given.
const COMMANDS = {
  ...Object.fromEntries(["basename", "cat", "cd", "cmp", "comm", "cut", "diff", "dirname", "du", "echo", "false", "fold", "grep", "head", "jq",
    "ls", "md5sum", "nl", "od", "paste", "printf", "pwd", "readlink", "realpath", "sha256sum", "stat", "tac", "tail", "test", "tr", "true", "wc",
  ].map((name) => [name, plain])),
  find: (args) => !args.some((arg) => /^-(?:exec|ok|delete|fprint|fls)/.test(arg)),
  git,
  rg: without("--pre", "--hostname-bin"),
  sed: ([option, script, ...files]) => option === "-n" && PRINTED_LINES.test(script) && !files.some((file) => file.startsWith("-")),
  sort: (args) => !args.some((arg) => /^-[^-]*[oT]/.test(arg) || ["--output", "--compress-program", "--temporary-directory", "--files0-from"].some((o) => begins(arg, o))),
  t3: (args) => T3.test(args.join(" ")),
  uniq: (args) => args.filter((arg) => !arg.startsWith("-")).length < 2,
};

const HINT = "This session only reads. Use the reading tools of your client, or plain commands such as git log, git diff, git show, cat, " +
  "rg, find and sed -n '1,80p', joined by |, && or ;. Put patterns in quotes, and leave out variables, substitutions and redirections.";

// Why a call is refused; null for one that reads.
export const refusalOf = (tool, input) => {
  if (TOOLS.has(tool) || HELPERS.test(tool) || SUBMIT.test(tool)) return null;
  if (tool !== "Bash") return `${tool} is not among its tools. ${HINT}`;
  const commands = commandsIn(input.command);
  if (typeof commands === "string") return `The command holds ${commands}. ${HINT}`;
  const refused = commands.find(([name, ...args]) => !Object.hasOwn(COMMANDS, name) || !COMMANDS[name](args));
  return refused ? `\`${refused.join(" ").slice(0, 80)}\` is not among the commands that read. ${HINT}` : null;
};

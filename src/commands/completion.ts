import { Exit, type Invocation } from "../lib/io.ts";
import { helpWidth } from "../core/help/formatter.ts";
import { commandHelp } from "../core/help/render.ts";
import type { HelpDoc } from "../core/spec.ts";

export type Shell = "bash" | "zsh" | "fish" | "powershell";

const SUPPORTED_SHELLS: readonly Shell[] = [
  "bash",
  "zsh",
  "fish",
  "powershell",
];

const COMPLETION_HELP_DOC: HelpDoc = {
  usage: "[OPTIONS] <bash|zsh|fish|powershell>",
  text:
    "Generate shell completion scripts for both oci and boci.\n\n" +
    "Examples:\n\n" +
    '  Bash:       eval "$(boci completion bash)"\n' +
    '  Zsh:        eval "$(boci completion zsh)"\n' +
    "  Fish:       boci completion fish | source\n" +
    "  PowerShell: boci completion powershell | Out-String | Invoke-Expression",
  records: [
    ["-s, --shell TEXT", "Shell type: bash, zsh, fish, or powershell."],
    ["-h, --help", "Show this message and exit."],
  ],
  parse: { interspersed: false, ignoreUnknown: false, allowExtra: false },
};

const BASH_SCRIPT = `# bash completion for oci and boci
_boci_completion() {
    local response line
    response=$(COMP_WORDS="\${COMP_WORDS[*]}" COMP_CWORD="$COMP_CWORD" _OCI_COMPLETE=bash_complete "$1" 2>/dev/null)
    COMPREPLY=()
    if [[ -n "$response" ]]; then
        while IFS= read -r line; do
            COMPREPLY+=("$line")
        done <<< "$response"
    fi
    return 0
}

complete -o default -F _boci_completion oci boci
`;

const ZSH_SCRIPT = `#compdef oci boci

_boci_completion() {
    local -a completions
    local -a completions_with_descriptions
    local response line value desc

    response=$(COMP_WORDS="\${words[*]}" COMP_CWORD=$((CURRENT-1)) _OCI_COMPLETE=zsh_complete "\${words[1]}" 2>/dev/null)
    for line in \${(f)response}; do
        if [[ "$line" == *$'\\t'* ]]; then
            value="\${line%%$'\\t'*}"
            desc="\${line#*$'\\t'}"
            completions_with_descriptions+=("\${value//:/\\\\:}:\${desc}")
        elif [[ -n "$line" ]]; then
            completions+=("$line")
        fi
    done

    if (( \${#completions_with_descriptions} > 0 )); then
        _describe -V 'completions' completions_with_descriptions
    fi
    if (( \${#completions} > 0 )); then
        compadd -U -V 'completions' -a completions
    fi
    if (( \${#completions_with_descriptions} == 0 && \${#completions} == 0 )); then
        _files
    fi
}

if [[ "$zsh_eval_context[-1]" == "loadautofunc" ]]; then
    _boci_completion "$@"
else
    compdef _boci_completion oci boci
fi
`;

const FISH_SCRIPT = `# fish completion for oci and boci
function __boci_complete
    set -l tokens (commandline -opc)
    set -l current (commandline -ct)
    set -l cword (count $tokens)
    set -l words (string join ' ' -- $tokens $current)
    env COMP_WORDS="$words" COMP_CWORD="$cword" _OCI_COMPLETE=fish_complete $tokens[1] 2>/dev/null
end

complete -c oci -f -a '(__boci_complete)'
complete -c boci -f -a '(__boci_complete)'
`;

const POWERSHELL_SCRIPT = `# PowerShell completion for oci and boci
$__bociCompleterBlock = {
    param($wordToComplete, $commandAst, $cursorPosition)

    $tokens = @()
    foreach ($elem in $commandAst.CommandElements) {
        $tokens += $elem.Extent.Text
    }

    $cword = $tokens.Count
    if ($wordToComplete -ne "") {
        $cword = $tokens.Count - 1
    } else {
        $tokens += ""
    }

    $prevWords = $env:COMP_WORDS
    $prevCword = $env:COMP_CWORD
    $prevComplete = $env:_OCI_COMPLETE
    try {
        $env:COMP_WORDS = ($tokens -join " ")
        $env:COMP_CWORD = "$cword"
        $env:_OCI_COMPLETE = "powershell_complete"
        $exe = $tokens[0]
        $output = & $exe 2>$null
    } finally {
        $env:COMP_WORDS = $prevWords
        $env:COMP_CWORD = $prevCword
        $env:_OCI_COMPLETE = $prevComplete
    }

    foreach ($line in $output) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $parts = $line -split "\`t", 2
        $val = $parts[0]
        $desc = if ($parts.Count -gt 1 -and $parts[1]) { $parts[1] } else { $val }
        [System.Management.Automation.CompletionResult]::new($val, $val, 'ParameterValue', $desc)
    }
}

Register-ArgumentCompleter -Native -CommandName 'oci' -ScriptBlock $__bociCompleterBlock
Register-ArgumentCompleter -Native -CommandName 'boci' -ScriptBlock $__bociCompleterBlock
`;

/** Returns a ready-to-source completion script for the given shell registering both oci and boci. */
export function generateCompletionScript(shell: Shell): string {
  switch (shell) {
    case "bash":
      return BASH_SCRIPT;
    case "zsh":
      return ZSH_SCRIPT;
    case "fish":
      return FISH_SCRIPT;
    case "powershell":
      return POWERSHELL_SCRIPT;
  }
}

function isShell(value: string): value is Shell {
  return (SUPPORTED_SHELLS as readonly string[]).includes(value);
}

/** Handles `boci completion <bash|zsh|fish|powershell>` (ADR 0005). */
export async function runCompletion(
  io: Invocation,
  args: string[],
  helpRequested: boolean,
): Promise<never> {
  if (helpRequested) {
    io.out(
      `${commandHelp("oci completion", COMPLETION_HELP_DOC, helpWidth(io))}\n`,
    );
    throw new Exit(0);
  }

  let shellArg: string | undefined;
  for (let i = 0; i < args.length; i++) {
    const tok = args[i];
    if (tok === undefined) continue;
    if (tok === "-s" || tok === "--shell") {
      const next = args[i + 1];
      if (next === undefined) {
        io.err(
          `Usage: oci completion ${COMPLETION_HELP_DOC.usage}\n\nError: Option '${tok}' requires an argument.\n`,
        );
        throw new Exit(2);
      }
      shellArg = next;
      i++;
      continue;
    }
    if (tok.startsWith("--shell=")) {
      shellArg = tok.slice("--shell=".length);
      continue;
    }
    if (tok.startsWith("-")) {
      io.err(
        `Usage: oci completion ${COMPLETION_HELP_DOC.usage}\n\nError: No such option: ${tok}\n`,
      );
      throw new Exit(2);
    }
    if (shellArg !== undefined) {
      io.err(
        `Usage: oci completion ${COMPLETION_HELP_DOC.usage}\n\nError: Got unexpected extra argument (${tok})\n`,
      );
      throw new Exit(2);
    }
    shellArg = tok;
  }

  if (!shellArg) {
    io.err(
      `Usage: oci completion ${COMPLETION_HELP_DOC.usage}\n\nError: Missing argument 'SHELL'. Choose from: ${SUPPORTED_SHELLS.join(", ")}.\n`,
    );
    throw new Exit(2);
  }

  const normalized = shellArg.toLowerCase();
  if (!isShell(normalized)) {
    io.err(
      `Usage: oci completion ${COMPLETION_HELP_DOC.usage}\n\nError: Invalid shell '${shellArg}'. Choose from: ${SUPPORTED_SHELLS.join(", ")}.\n`,
    );
    throw new Exit(2);
  }

  io.out(generateCompletionScript(normalized));
  throw new Exit(0);
}

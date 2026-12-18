import type { AgentInput } from './agents'

// WWG keeps its own launch descriptions. Browsing never resolves a package or runs a process.
export type ProviderSpec = AgentInput & {
  id: string
  docs: string
  runner?: { command: 'npx' | 'uvx'; args: string[] }
  preset?: boolean
  install?: string
}
function spec(id: string, name: string, launch: string, docs: string, fallback?: string): ProviderSpec {
  const [command,...args] = launch.split(' ')
  const [runner,...params] = (fallback ?? '').split(' ')
  return { id, name, command, args, docs: 'https://' + docs,
    ...(runner === 'npx' || runner === 'uvx' ? { runner:{ command:runner, args:params } } : {}) }
}
const builtIn = (id: string, name: string, launch: string, docs: string, install?: string): ProviderSpec =>
  ({ ...spec(id, name, launch, docs), preset: true, install })

export const agentCatalog: ProviderSpec[] = [
  builtIn('claude','Claude Code','claude','code.claude.com/docs/en/overview'),
  builtIn('codex','Codex','codex','developers.openai.com/codex/cli/'),
  builtIn('copilot','GitHub Copilot','copilot --acp --stdio','docs.github.com/en/copilot/reference/copilot-cli-reference/acp-server','npm install -g @github/copilot'),
  builtIn('opencode','OpenCode','opencode acp','opencode.ai/docs/'),
  builtIn('pi','Pi','pi-acp','github.com/Attamusc/pi-acp','npm install -g pi-acp'),
  builtIn('omp','Oh My Pi','omp --mode acp','github.com/can1357/oh-my-pi'),
  builtIn('antigravity','Antigravity','agy acp','antigravity.google/'),
  builtIn('muse','Muse Code','muse acp','paseo.sh/docs/supported-providers/muse'),
  builtIn('hermes','Hermes Agent','hermes acp','hermes-agent.nousresearch.com/'),
  spec('fx','fx','fx acp','paseo.sh/docs/supported-providers/fx'),
  spec('hoplite','Hoplite','hoplite acp','paseo.sh/docs/supported-providers/hoplite'),
  spec('goose','Goose','goose acp','block.github.io/goose/'),
  spec('agoragentic-acp','Agoragentic','agoragentic-mcp --acp','agoragentic.com','npx -y agoragentic-mcp@1.3.6 --acp'),
  spec('amp-acp','Amp','amp-acp','github.com/tao12345666333/amp-acp'),
  spec('auggie','Auggie CLI','auggie --acp','www.augmentcode.com/','npx -y @augmentcode/auggie@0.36.0 --acp'),
  spec('autohand','Autohand Code','autohand-acp','www.autohand.ai/cli/','npx -y @autohandai/autohand-acp@0.2.1'),
  spec('cline','Cline','cline --acp','cline.bot/cli','npx -y cline@3.0.73 --acp'),
  spec('codebuddy-code','Codebuddy Code','codebuddy --acp','www.codebuddy.cn/cli/'),
  spec('codewhale','CodeWhale','codewhale serve --acp','codewhale.net/'),
  spec('cortex-code','Cortex Code','cortex acp serve','docs.snowflake.com/en/user-guide/cortex-code/cortex-code-cli'),
  spec('corust-agent','Corust Agent','corust-agent-acp','github.com/Corust-ai/corust-agent-release/releases'),
  spec('crow-cli','crow-cli','crow-cli acp','crow-ai.dev/'),
  spec('cursor','Cursor','cursor-agent acp','docs.cursor.com/en/cli/overview'),
  spec('deepagents','DeepAgents','deepagents-acp','docs.langchain.com/oss/javascript/deepagents/overview','npx -y deepagents-acp@0.1.36'),
  spec('devin','Devin CLI','devin acp','cli.devin.ai/docs'),
  spec('dimcode','DimCode','dimcode acp','dimcode.dev/docs/acp.html','npx -y dimcode@0.5.21 acp'),
  spec('dirac','Dirac','dirac --acp','dirac.run','npx -y dirac-cli@0.5.23 --acp'),
  spec('factory-droid','Factory Droid','droid exec --output-format acp-daemon','factory.ai/product/cli','npx -y droid@1.20.0 exec --output-format acp-daemon'),
  spec('fast-agent','fast-agent','fast-agent-acp -x','fast-agent.ai/acp/','uvx --from fast-agent-acp==0.10.47 fast-agent-acp -x'),
  spec('gemini','Gemini CLI','gemini --acp','geminicli.com','npx -y @google/gemini-cli@0.65.0 --acp'),
  spec('gjc','Gajae Code','gjc acp','gajae-code.com'),
  spec('glm-acp-agent','GLM Agent','glm-acp-agent','github.com/stefandevo/glm-acp-agent','npx -y glm-acp-agent@1.15.0'),
  spec('grok','Grok','grok agent stdio','docs.x.ai/build/overview'),
  spec('junie','Junie','junie --acp true','junie.jetbrains.com/docs/junie-cli-acp.html'),
  spec('kilo','Kilo Code','kilo acp','kilo.ai/docs/code-with-ai/platforms/cli'),
  spec('kiro','Kiro CLI','kiro-cli acp','kiro.dev/docs/cli/acp/'),
  spec('kimi','Kimi Code CLI','kimi acp','github.com/MoonshotAI/kimi-code'),
  spec('minimax-code','MiniMax Code','mcode acp','agent.minimax.io','npx -y -p @minimax-ai/code@0.6.13 mcode acp'),
  spec('minion-code','Minion Code','minion-code acp','github.com/femto/minion-code','uvx --from minion-code==0.1.45 minion-code acp'),
  spec('mistral-vibe','Mistral Vibe','vibe-acp','github.com/mistralai/mistral-vibe'),
  spec('nova','Nova','nova acp','www.compassap.ai/portfolio/nova.html','npx -y @compass-ai/nova@1.1.59 acp'),
  spec('poolside','Poolside','pool acp','docs.poolside.ai/cli/pool'),
  spec('qoder','Qoder CLI','qodercli --acp','qoder.com','npx -y @qoder-ai/qodercli@1.1.78 --acp'),
  spec('qwen-code','Qwen Code','qwen --acp --experimental-skills','qwenlm.github.io/qwen-code-docs/en/users/overview','npx -y @qwen-code/qwen-code@0.26.0 --acp --experimental-skills'),
  spec('sigit','siGit Code','sigit','github.com/getsigit/sigit'),
  spec('stakpak','Stakpak','stakpak acp','stakpak.dev/'),
  spec('traecli','TRAE CLI','traecli acp serve','docs.trae.cn/cli_get-started-with-trae-cli'),
  spec('vtcode','VT Code','vtcode acp','github.com/vinhnx/VTCode/blob/main/docs/guides/zed-acp.md'),
]

export function catalogMatch(input: Pick<AgentInput,'command'|'args'>) {
  const exe = input.command.split('/').at(-1)
  const matches = (candidate: Pick<AgentInput,'command'|'args'>) =>
    candidate.command === exe && candidate.args.length === input.args.length && candidate.args.every((a,i) => a === input.args[i])
  return agentCatalog.find(p => matches(p) || (p.runner && matches(p.runner)))
}

/**
 * As mensagens do CLI em português. Tipadas pelas inglesas (en.ts): uma mensagem que falte não compila.
 * Nomes de comandos e flags, JSON, eventos e o código Mermaid não se traduzem. Layer: cli
 */
import type { Messages } from "./en";

const plural = (n: number, one: string, many: string) => (n === 1 ? one : many);

export const pt: Messages = {
	unknownCommand: (command) => `comando desconhecido "${command}"`,
	unknownFlag: (flag) => `opção desconhecida ${flag}`,
	doesNotTake: (command, flag) => `${command} não aceita --${flag}`,
	takenBy: (commands) => `aceita por: ${commands}`,
	takesArgs: (command, what, max, got) =>
		`${command} recebe ${what} argumento${max === 1 ? "" : "s"}, recebeu ${got}`,
	argRange: (min, max) => `de ${min} a ${max}`,
	didYouMean: (what) => `você quis dizer ${what}?`,
	seeHelp: "rode esteira --help para ver os comandos e opções",
	invalidSpec: "spec inválida",
	badLang: (value) => `--lang ${value}: use en ou pt`,
	completionShell: (value) =>
		`completion recebe zsh, bash ou fish, recebeu "${value}"`,
	cancelled: "cancelado",

	exportsNoPipe: (target) => `${target} não exporta nenhuma pipe`,
	exportsSeveral: (target, n, names) =>
		`${target} exporta ${n} pipes; escolha uma com --pipe (${names})`,
	hasNoPipe: (target, name, names) =>
		`${target} não tem a pipe "${name}" (${names})`,
	notJSON: (what, reason) =>
		`${what}: JSON inválido (${reason}); passe JSON ou @arquivo.json`,
	cannotReadAs: (what, path) => `${what}: não consegui ler ${path}`,
	cannotRead: (file) => `não consegui ler ${file}`,
	notSnapshot: (file) =>
		`snapshot: ${file} não é um snapshot da esteira (sem pipe ou trail)`,
	noRegistryExport: (file) =>
		`${file} não exporta um registry (export const registry = { functions, pipes, ... })`,

	stages: (n) => `${n} ${plural(n, "etapa", "etapas")}`,
	pipeAlias: (name) => `(pipe "${name}")`,

	runNeedsRegistry:
		"rodar uma spec precisa das funções dela: passe --registry <módulo que exporta registry>",
	resumeNeedsRegistry:
		"retomar uma spec precisa das funções dela: passe --registry <módulo que exporta registry>",
	resumeNeedsSnapshot: "resume precisa de --snapshot <arquivo>",
	signalFormat: (value) =>
		`--signal ${value}: use caminho=json ou caminho=@arquivo`,
	output: "saída",
	suspendedWaiting: "suspensa, aguardando:",
	saveHint:
		"dica: --save <arquivo> guarda o snapshot; depois esteira resume ... --signal <caminho>=<json>",
	snapshotSaved: (file) => `snapshot salvo em ${file}`,
	noSnapshot: "nenhum snapshot para salvar (a execução não gerou nenhum)",

	snapshotHead: (pipe, runId, version, format) =>
		`${pipe}  execução ${runId}  versão ${version}${format ? `  ${format}` : ""}`,
	finished: "terminou",
	suspendedAt: (at) => `suspensa em ${at}`,
	stoppedBefore: (at, failed) =>
		`parou antes de ${at}${failed ? " (um nó falhou)" : ""}`,
	statePaths: (n, paths) =>
		`estado: ${n} caminhos${n > 0 ? ` (${paths})` : ""}`,
	trail: "trilha:",
	drawingNeedsPipe:
		"desenhar um snapshot precisa da pipe dele: esteira snapshot <arquivo> <módulo|spec.json>",
	snapshotOtherPipe: (snapshot, pipe) =>
		`atenção: o snapshot é de "${snapshot}", a pipe é "${pipe}"`,

	valid: "válida",
	namesNotChecked:
		"nomes de funções, codecs e condições de retry não verificados: passe --registry",

	wrote: (file) => `escrevi ${file}`,
	opening: (file) => `abrindo ${file}`,
	opaque: (path, kind, why) => `opaco: ${path} (${kind}): ${why}`,
	opaqueCount: (n) =>
		`${n} nó${n === 1 ? " está opaco" : "s estão opacos"}: fromJSON recusa esta spec`,
	opaqueNoRegistry:
		"sem registry: passe --registry <módulo>, ou exporte um registry do módulo, para nomear as funções",
	why: {
		function: "a função é inline, ou o registry não a tem",
		undo: "o undo não está no registry, ou recebe o estado (o JSON chama o undo com a saída e o ctx)",
		selector:
			"o seletor é uma função: o JSON o escreve como caminho ou expressão",
		predicate:
			"o predicado é uma função: o JSON o escreve como caminho ou expressão",
		map: "a lista é uma função: o JSON a escreve como caminho ou expressão",
		from: "o from é uma função: o JSON o escreve como template",
		wait: "o data é uma função, ou o validate não está no registry",
		codec: "o codec não está no registry",
		"retry.when": "a condição de retry não está no registry",
		"retry.delay": "o delay do retry é uma função: o JSON só aceita número",
		"retry.until":
			"o retry.until é uma função: o JSON só aceita um path ou uma expressão sobre $output",
		capture: "o capture é uma função: o JSON só aceita false",
	},

	thrown: "lançado",
	code: "código",
	details: "detalhes",
	at: "em",
	attempt: "tentativa",
	phase: "fase",
	root: "(raiz)",
	undoFailed: "undo falhou",
	hint: "dica",
	hints: {
		pickPipe: "adicione --pipe <nome>, ou rode num terminal para escolher uma",
		registry:
			"uma spec JSON roda com o módulo das funções dela: --registry flows.ts",
		typescript:
			"o Node não carrega este módulo TypeScript: rode com o Bun, bunx --bun esteira ...",
		notFound: "confira o caminho: ele é lido a partir do diretório atual",
		json: "coloque o JSON entre aspas: --input '{\"id\":1}', ou leia de um arquivo: --input @input.json",
		signalRefused:
			"a espera continua aberta: nada rodou e o snapshot não mudou; responda de novo",
	},

	status: {
		pending: "pendente",
		running: "rodando",
		ok: "ok",
		error: "erro",
		aborted: "abortado",
		timeout: "tempo esgotado",
		skipped: "pulado",
		restored: "restaurado",
		suspended: "suspenso",
		undone: "desfeito",
	},

	elapsed: "decorrido",
	summary: "resumo",
	runId: "execução",
	took: "levou",
	nodes: (n) => `${n} ${plural(n, "nó", "nós")}`,
	interrupted: "interrompido: a execução foi abortada",

	pickPipe: "Qual pipe?",
	pickTarget: "Qual módulo ou spec?",
	pickAction: "E agora?",
	filter: "digite para filtrar",
	keysSelect: "↑↓ mover · enter escolher · esc cancelar",
	keysPrompt: "enter enviar · esc pular",
	noTargets: "nenhum módulo ou spec daqui exporta uma pipe",
	typeInput: "digitar JSON ou @arquivo…",
	typeTarget: "Caminho de um módulo ou spec (vazio para sair)",
	answerWait: (path) => `Responda a espera "${path}" (JSON ou @arquivo)`,
	inputFor: (pipe) =>
		`Entrada de ${pipe} (JSON ou @arquivo; vazio para nenhuma)`,
	waitData: "dados",
	runs: "o mesmo que",
	actions: {
		tree: "ver a árvore",
		run: "rodar",
		mermaid: "abrir o diagrama no navegador",
		json: "imprimir a spec JSON",
		list: "listar as pipes",
	},
	tagline: "pipes tipadas, vistas e depuradas no terminal",

	help: {
		usage: "uso",
		commands: "comandos",
		options: "opções",
		groups: {
			choose: "escolhendo a pipe",
			draw: "desenhando (mermaid, run, resume, snapshot)",
			run: "rodando (run, resume)",
			snapshot: "snapshot",
			json: "json",
			general: "geral",
		},
		command: {
			list: "as pipes que um módulo exporta (ou que uma spec monta)",
			tree: "a estrutura como árvore de texto (todas as pipes sem --pipe)",
			mermaid: "o diagrama Mermaid: o código, ou --out, --link, --open",
			run: "roda uma pipe e desenha como foi",
			resume: "retoma um snapshot e desenha como foi",
			snapshot: "o que um snapshot guarda; a árvore dele quando a pipe é dada",
			validate: "todos os problemas de uma spec JSON",
			json: "a spec JSON de uma pipe (pipe.toJSON), nomeando funções registradas",
			completion: "o script de autocompletar de um shell: zsh, bash ou fish",
		},
		flag: {
			pipe: "nome do export ou da pipe (necessário quando o módulo exporta várias)",
			registry:
				"para uma spec.json: o módulo que exporta o registry dela; sem ele a spec pode ser desenhada (funções são stubs) mas não rodada",
			mermaid:
				"imprime o código Mermaid (run, resume e snapshot pintam o status de cada nó)",
			link: "imprime um link do mermaid.live (o diagrama vai no fragmento da URL)",
			open: "escreve uma página HTML no diretório temporário e abre no navegador",
			out: "escreve o resultado num arquivo (um diagrama: .html, .md ou o código)",
			input: "a entrada da execução (run)",
			parent: "o estado pai, para uma pipe que declara um",
			"run-id": "o id da execução (run; padrão cli-<tempo>)",
			watch: "redesenha a árvore ao vivo enquanto roda (só no terminal)",
			events: "imprime cada evento como uma linha JSON",
			capture: "coloca entradas e saídas nos eventos (com --events)",
			save: "escreve o último snapshot (execuções que falharam ou suspensas retomam dele)",
			"no-output": "não imprime a saída de uma execução que terminou",
			stack: "imprime a stack do erro",
			snapshot: "o snapshot a retomar (resume)",
			rerun:
				"roda este caminho de novo mesmo que o snapshot o tenha (repetível)",
			signal:
				"responde uma espera, por caminho ou token; caminho=@arquivo lê um arquivo (repetível)",
			state: "imprime o estado que o snapshot guarda",
			strict:
				"sai com 1 quando um nó fica opaco (uma spec que fromJSON recusa)",
			plain: "texto puro: sem cores, sem tela ao vivo, sem perguntas",
			json: "um único documento JSON no stdout, para scripts",
			lang: "o idioma: en ou pt (padrão: o do sistema, ou ESTEIRA_LANG)",
			help: "esta ajuda",
		},
		footer: [
			"O módulo é importado, então o código de topo dele roda; exporte as pipes e deixe efeitos colaterais de fora.",
			"Códigos de saída: 0 ok (uma execução suspensa também), 1 uma execução que falhou ou spec inválida, 2 um erro na linha de comando.",
		],
	},
};

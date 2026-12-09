import { useState, useEffect, useRef, useMemo, createContext } from 'react'
import { CodeLanguage } from '../constants'
import { Example, Examples } from '../examples'

import { determineCode, determineLanguage, pushNewURL } from '../utils'
import { initialExecutionMode, getExecutionBackend, type ExecutionMode } from '../execution'


interface CodeContextContent {
    code: string;
    getCode: () => string;
    codeLanguage: CodeLanguage
    onLanguageChange: (language: CodeLanguage) => void,
    examples: Example[],
    onChange: (code: string) => void;
    rightPanelMode: boolean;
    onChangeRightPanelMode: (val: boolean) => void;
    executionMode: ExecutionMode;
    onExecutionModeChange: (mode: ExecutionMode) => void;
}

export const CodeContext = createContext<CodeContextContent>({
    code: "",
    getCode: () => "",
    codeLanguage: CodeLanguage.JAVASCRIPT,
    onLanguageChange: () => {},
    examples: [],
    onChange: () => null,
    rightPanelMode: true,
    onChangeRightPanelMode: () => null,
    executionMode: 'server',
    onExecutionModeChange: () => null,
})

type Draft = { code: string; language: CodeLanguage }
const storageKey = (mode: ExecutionMode, field: 'code' | 'language') =>
    mode === 'server' ? field : `${field}:${mode}`

function initialDraft(mode: ExecutionMode): Draft {
    const backend = getExecutionBackend(mode)
    let language = backend.languages.includes(CodeLanguage.JAVASCRIPT)
        ? CodeLanguage.JAVASCRIPT : backend.languages[0]
    try {
        const saved = mode === 'server' ? determineLanguage()
            : window.localStorage.getItem(storageKey(mode, 'language')) as CodeLanguage
        if (backend.languages.includes(saved)) language = saved
    } catch { /* Storage can be unavailable; backend defaults still work. */ }
    return { code: '', language }
}

function storeDraft(mode: ExecutionMode, draft: Draft): void {
    try {
        window.localStorage.setItem(storageKey(mode, 'code'), draft.code)
        window.localStorage.setItem(storageKey(mode, 'language'), draft.language)
    } catch { /* Disabled storage must not discard the in-memory draft. */ }
}

const CodeContextProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
    const [editor, setEditor] = useState(() => {
        const mode = initialExecutionMode()
        return { mode, draft: initialDraft(mode) }
    })
    const { mode: executionMode, draft: { code, language: codeLanguage } } = editor
    const activeMode = useRef(executionMode)
    const drafts = useRef<Partial<Record<ExecutionMode, Draft>>>({
        [executionMode]: editor.draft,
    })
    const initialized = useRef(new Set<ExecutionMode>())
    const revision = useRef(0)
    const backend = useMemo(() => getExecutionBackend(executionMode), [executionMode])
    const [rightPanelMode, setRightPanelMode] = useState(backend.supportsSharing)
    const examples = backend.examples ?? Examples[codeLanguage]

    const replaceDraft = (mode: ExecutionMode, next: Draft) => {
        drafts.current[mode] = next
        if (activeMode.current === mode) setEditor({ mode, draft: next })
    }

    const updateCode = (next: string) => {
        const mode = activeMode.current
        const draft = drafts.current[mode]!
        if (draft.code === next) return
        revision.current++
        initialized.current.add(mode)
        replaceDraft(mode, { ...draft, code: next })
    }

    useEffect(() => {
        if (initialized.current.has(executionMode)) return
        let live = true
        const startedAtRevision = revision.current
        const apply = (next: string) => {
            // A share request owns only its original activation and edit.
            if (!live || activeMode.current !== executionMode ||
                revision.current !== startedAtRevision) return
            initialized.current.add(executionMode)
            replaceDraft(executionMode, {
                ...drafts.current[executionMode]!, code: next ?? '',
            })
        }
        void determineCode(apply, examples, {
            allowSharing: backend.supportsSharing,
            storageKey: storageKey(executionMode, 'code'),
        }).catch(() => apply(examples[0]?.code ?? ''))
        return () => { live = false }
    }, [executionMode, codeLanguage, examples, backend.supportsSharing])

    useEffect(() => {
        const timer = setTimeout(() => {
            if (initialized.current.has(executionMode))
                storeDraft(executionMode, { code, language: codeLanguage })
        }, 500)
        return () => clearTimeout(timer)
    }, [executionMode, code, codeLanguage])

    useEffect(() => () => {
        revision.current++
        const mode = activeMode.current
        if (initialized.current.has(mode)) storeDraft(mode, drafts.current[mode]!)
    }, [])

    const handleSetExecutionMode = (mode: ExecutionMode) => {
        const previous = activeMode.current
        if (mode === previous) return
        // Flush before cancelling the old debounce; other backends use their
        // own keys and cannot replace the server draft.
        if (initialized.current.has(previous))
            storeDraft(previous, drafts.current[previous]!)
        revision.current++
        activeMode.current = mode
        const next = drafts.current[mode] ?? initialDraft(mode)
        drafts.current[mode] = next
        setEditor({ mode, draft: next })
        setRightPanelMode(getExecutionBackend(mode).supportsSharing)
    }

    const handleSetLanguage = (language: CodeLanguage) => {
        const mode = activeMode.current
        const draft = drafts.current[mode]!
        const selected = getExecutionBackend(mode)
        if (language === draft.language || !selected.languages.includes(language)) return
        if (selected.supportsSharing) {
            const params = new URLSearchParams(window.location.search)
            params.set("l", language)
            pushNewURL(params)
        }
        revision.current++
        initialized.current.delete(mode)
        try { window.localStorage.removeItem(storageKey(mode, 'code')) } catch {}
        replaceDraft(mode, { code: '', language })
        setRightPanelMode(true)
    }

    return (
        <CodeContext.Provider value={{
            code,
            getCode: () => drafts.current[activeMode.current]!.code,
            codeLanguage: codeLanguage,
            onLanguageChange: handleSetLanguage,
            examples,
            onChange: updateCode,
            rightPanelMode,
            onChangeRightPanelMode: setRightPanelMode,
            executionMode,
            onExecutionModeChange: handleSetExecutionMode
        }}>
            {children}
        </CodeContext.Provider>
    )
}

export default CodeContextProvider

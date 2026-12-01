import { useState, useEffect, useRef, createContext } from 'react'
import { CodeLanguage } from '../constants'
import { Example, Examples } from '../examples'

import useDebounceCallback from '../hooks/useDebounceCallback'
import { determineCode, determineLanguage, pushNewURL } from '../utils'
import { initialExecutionMode, localExample, type ExecutionMode } from '../unkernelExecution'

const localExamples: Example[] = [{ id: 'local-chromium', title: 'Chromium: offline page', code: localExample() }]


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

type CodeContextProviderProps = {
    children: React.ReactNode;
}

const CodeContextProvider: React.FC<CodeContextProviderProps> = ({ children }) => {
    const [code, setCode] = useState<string>("")
    const [executionMode, setExecutionMode] = useState<ExecutionMode>(initialExecutionMode)
    // Mailbox for execution: setState does not update `code` in this click or
    // after await (Turnstile). A useEffect copy is still stale in that click.
    const latestCode = useRef(code)
    const [rightPanelMode, setRightPanelMode] = useState(initialExecutionMode() !== 'unkernel')
    const [codeLanguage, setCodeLanguage] = useState<CodeLanguage>(initialExecutionMode() === 'unkernel' ? CodeLanguage.JAVASCRIPT : determineLanguage())

    const updateCode = (next: string) => {
        latestCode.current = next
        setCode(next)
    }

    // Store the code in localstorage with a 500ms debounce on change
    const handleLazyStore = ()=>{
        if (window.localStorage) {
            window.localStorage.setItem("code", code)
            window.localStorage.setItem("language", codeLanguage)
        }
    }
    const [debouncedCallback] = useDebounceCallback(handleLazyStore, 500)
    useEffect(()=>{
        debouncedCallback()
    }, [code, debouncedCallback])

    const examples = executionMode === 'unkernel' ? localExamples : Examples[codeLanguage]

    // determine the code which should be loaded on the application start
    useEffect(() => {
        determineCode(next => updateCode(next), examples)
    }, [examples])

    const handleSetLanguage = (language: CodeLanguage) => {
        if (language === codeLanguage)
            return
        const params = new URLSearchParams(window.location.search)
        params.set("l", language)
        pushNewURL(params)
        setCodeLanguage(language)
        updateCode("")
        if (window.localStorage) {
            window.localStorage.removeItem("code")
        }
        setRightPanelMode(true)
    }

    return (
        <CodeContext.Provider value={{
            code,
            getCode: () => latestCode.current,
            codeLanguage: codeLanguage,
            onLanguageChange: handleSetLanguage,
            examples,
            onChange: updateCode,
            rightPanelMode,
            onChangeRightPanelMode: setRightPanelMode,
            executionMode,
            onExecutionModeChange: setExecutionMode
        }}>
            {children}
        </CodeContext.Provider>
    )
}

export default CodeContextProvider

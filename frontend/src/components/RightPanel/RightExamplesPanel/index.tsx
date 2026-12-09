import { useState, useEffect, useContext } from 'react'
import { PanelGroup, Panel } from 'rsuite'

import { pushNewURL } from '../../../utils'
import { CodeContext } from '../../CodeContext'

import styles from './index.module.css'

const RightExamplesPanel: React.FunctionComponent = () => {
    const [expandedID, setExpandedId] = useState<string>()
    const { code, onChange, examples } = useContext(CodeContext)
    useEffect(() => {
        setExpandedId(examples.find(example => example.code === code)?.id)
    }, [code, examples])
    const handleOnSelect = (eventKey: string | number | undefined): void => {
        if (!eventKey)
            return;
        setExpandedId(eventKey as string)
        const params = new URLSearchParams(window.location.search)
        params.set("e", String(eventKey))
        params.delete("s")
        pushNewURL(params)

        const example = examples.find(example => example.id === eventKey)
        if (example) {
            onChange(example.code)
        }
    }
    return (
        <>
            <PanelGroup accordion bordered onSelect={handleOnSelect}>
                {examples?.map((example, idx) => <Panel key={example.id} eventKey={example.id} header={<>
                    <a className={styles.exampleLink} href={`/?e=${example.id}`} onClick={(e: React.MouseEvent): void => e.preventDefault()}>
                        {example.title}
                    </a>
                </>} expanded={example.id === expandedID}>
                    <p>{example.description}</p>
                </Panel>
                )}
            </PanelGroup>
        </>
    )
}

export default RightExamplesPanel
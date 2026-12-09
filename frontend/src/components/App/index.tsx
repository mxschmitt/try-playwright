import { Col, Container, Content, CustomProvider, Grid, HStack, Loader, Panel, Row } from 'rsuite'
import { ExecutionControls, ExecutionStatus, useExecutionController } from '../../execution/react'
import RightPanel from '../RightPanel'
import Header from '../Header'
import Footer from '../Footer'
import Editor from '../Editor'
import useDarkMode from '../../hooks/useDarkMode'
import styles from './index.module.css'

const filledPanelBody = {
  flex: 1,
  minHeight: 0,
  display: 'flex',
  flexDirection: 'column',
} as const

const App: React.FunctionComponent = () => {
  const execution = useExecutionController()
  const [darkMode] = useDarkMode()

  return (
    <CustomProvider theme={darkMode ? 'dark' : 'light'}>
      <Container h="100%">
        <Header />
        <Content minh={0} overflow="auto" display="flex" direction="column">
          <Grid fluid data-testid="app-main" w="100%" flex={1} minh={0} display="flex" direction="column">
            <Row flex={1} minh={0} w="100%">
              <Col span={{ xs: 24, md: 12 }} minw={0} minh={0} pos="relative" display="flex" direction="column" className={styles.editorColumn} data-testid="app-editor-column">
                {execution.loading && <Loader center content="loading" backdrop style={{ zIndex: 10 }} />}
                <Panel
                  bodyFill
                  flex={1}
                  minh={0}
                  w="100%"
                  display="flex"
                  direction="column"
                  overflow="hidden"
                  bodyProps={{ style: filledPanelBody }}
                  header={
                    <HStack justify="space-between" align="center" w="100%" spacing={12}>
                      <span>Editor</span>
                      <ExecutionControls execution={execution} />
                    </HStack>
                  }
                >
                  <ExecutionStatus execution={execution} />
                  <Editor onExecution={execution.executeRef} />
                </Panel>
              </Col>
              <Col span={{ xs: 24, md: 12 }} minw={0} display="flex" direction="column" data-testid="app-examples-column">
                <RightPanel resp={execution.response} allowSharing={execution.canShare} />
              </Col>
            </Row>
          </Grid>
        </Content>
        <Footer />
      </Container>
    </CustomProvider>
  );
}

export default App;

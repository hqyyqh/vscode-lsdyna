import React from 'react';
import ReactDOM from 'react-dom/client';
import { EntityReferencesApp } from './EntityReferencesApp';
import { createEntityReferencesTransport } from './transport';
import '@vscode/codicons/dist/codicon.css';
import './styles.css';

class EntityReferencesErrorBoundary extends React.Component<{ children: React.ReactNode }, { failed: boolean }> {
    state = { failed: false };
    static getDerivedStateFromError() { return { failed: true }; }
    render() {
        if (!this.state.failed) return this.props.children;
        const zh = document.documentElement.lang.toLowerCase().startsWith('zh');
        return <div className="loading" role="alert">{zh ? '对象引用视图加载异常，请重新打开侧边栏。' : 'Entity References encountered an error. Reopen the view to retry.'}</div>;
    }
}

ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode><EntityReferencesErrorBoundary><EntityReferencesApp transport={createEntityReferencesTransport()} /></EntityReferencesErrorBoundary></React.StrictMode>,
);

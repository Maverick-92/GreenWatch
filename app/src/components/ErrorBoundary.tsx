import { Component, type ErrorInfo, type ReactNode } from 'react';

interface Props {
  children: ReactNode;
  resetKey?: string;
}

interface State {
  hasError: boolean;
  message: string;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = { hasError: false, message: '' };

  static getDerivedStateFromError(error: Error): State {
    return { hasError: true, message: error?.message || 'Unexpected UI error' };
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.hasError && prevProps.resetKey !== this.props.resetKey) {
      this.setState({ hasError: false, message: '' });
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    console.error('GreenWatch UI caught error:', error, info);
  }

  render() {
    if (this.state.hasError) {
      return (
        <div className="gw-card" style={{ textAlign: 'center', padding: 24 }}>
          <h3 className="gw-card-title" style={{ marginBottom: 8 }}>View recovered safely</h3>
          <p className="gw-card-sub" style={{ marginBottom: 14 }}>{this.state.message}</p>
          <button
            type="button"
            className="gw-btn primary sm"
            onClick={() => this.setState({ hasError: false, message: '' })}
          >
            Reload Section
          </button>
        </div>
      );
    }
    return this.props.children;
  }
}
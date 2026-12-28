import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, RefreshCw } from 'lucide-react';

interface Props {
  children: ReactNode;
  fallbackTitle?: string;
  resetKey?: string;
}

interface State {
  hasError: boolean;
  errorMessage: string;
  retryKey: number;
}

export class ErrorBoundary extends Component<Props, State> {
  state: State = {
    hasError: false,
    errorMessage: '',
    retryKey: 0,
  };

  static getDerivedStateFromError(error: Error): Partial<State> {
    return {
      hasError: true,
      errorMessage:
        error?.message || 'An unexpected rendering error occurred while opening this module.',
    };
  }

  componentDidUpdate(prevProps: Props) {
    if (this.state.hasError && this.props.resetKey !== prevProps.resetKey) {
      this.setState((prev) => ({
        hasError: false,
        errorMessage: '',
        retryKey: prev.retryKey + 1,
      }));
    }
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    if (import.meta.env?.DEV) {
      console.error('[ErrorBoundary] Module render failed:', error, info.componentStack);
    }
  }

  handleReset = () => {
    this.setState((prev) => ({
      hasError: false,
      errorMessage: '',
      retryKey: prev.retryKey + 1,
    }));
  };

  render() {
    if (this.state.hasError) {
      const displayMsg = import.meta.env?.DEV
        ? this.state.errorMessage
        : 'This module could not be displayed right now. You can retry or continue using other departments.';
      return (
        <div className="mx-auto my-8 max-w-xl rounded-xl border border-red-200 bg-white p-6 shadow-xs" role="alert">
          <div className="flex items-start gap-3">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg bg-red-50 text-red-700">
              <AlertTriangle className="h-5 w-5" />
            </div>
            <div className="space-y-2">
              <h2 className="text-sm font-bold text-[#020B2D]">
                {this.props.fallbackTitle || 'Unable to display this module'}
              </h2>
              <p className="text-xs text-slate-600">{displayMsg}</p>
              <div className="flex flex-wrap gap-2 pt-2">
                <button
                  type="button"
                  onClick={this.handleReset}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-[#020B2D] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#0F1D4A] cursor-pointer"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Try Again
                </button>
                <button
                  type="button"
                  onClick={() => window.location.assign('/')}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-[#020B2D] hover:bg-slate-50 cursor-pointer"
                >
                  Go to Dashboard
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }
    return <div key={this.state.retryKey}>{this.props.children}</div>;
  }
}

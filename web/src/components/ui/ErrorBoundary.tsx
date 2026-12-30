import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Home, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export interface ErrorBoundaryProps {
  title?: string;
  resetKey?: string | number;
  onGoHome?: () => void;
  children: ReactNode;
}

interface ErrorBoundaryState {
  error: Error | null;
  componentStack: string | null;
}

export class ErrorBoundary extends Component<
  ErrorBoundaryProps,
  ErrorBoundaryState
> {
  state: ErrorBoundaryState = {
    error: null,
    componentStack: null,
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return { error };
  }

  componentDidCatch(error: Error, info: ErrorInfo) {
    this.setState({ componentStack: info.componentStack ?? null });
    console.error('[Aporia ErrorBoundary]', error, info.componentStack);
  }

  componentDidUpdate(prevProps: ErrorBoundaryProps) {
    if (prevProps.resetKey !== this.props.resetKey && this.state.error) {
      this.setState({ error: null, componentStack: null });
    }
  }

  private handleReset = () => {
    this.setState({ error: null, componentStack: null });
  };

  private handleGoHome = () => {
    this.setState({ error: null, componentStack: null });
    this.props.onGoHome?.();
  };

  private handleReload = () => {
    if (typeof window !== 'undefined' && window.location) {
      window.location.reload();
    }
  };

  render() {
    const { error, componentStack } = this.state;
    if (!error) return this.props.children;

    const stackText = [error.stack, componentStack].filter(Boolean).join('\n\n');

    return (
      <div className="flex h-full w-full items-center justify-center bg-background p-6">
        <Card role="alert" className="w-full max-w-2xl border-rose-500/50">
          <CardContent className="space-y-5 p-6">
            <div className="flex items-start gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-rose-500/12 text-rose-500">
                <AlertTriangle className="size-5" />
              </div>
              <div className="min-w-0 flex-1">
                <div className="font-mono text-[10px] uppercase tracking-wider text-rose-600 dark:text-rose-400">
                  Runtime Error Captured
                </div>
                <h2 className="mt-1 text-base font-semibold text-foreground">
                  {this.props.title ?? '视图渲染异常'}
                </h2>
                <p className="mt-1.5 break-words font-mono text-xs text-muted-foreground">
                  {error.message || String(error)}
                </p>
              </div>
            </div>

            {stackText && (
              <details className="rounded-lg border border-border bg-muted/40 p-3">
                <summary className="cursor-pointer text-xs font-medium text-muted-foreground hover:text-foreground">
                  查看错误堆栈信息
                </summary>
                <pre className="mt-3 max-h-56 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-zinc-950 p-3 font-mono text-[11px] leading-relaxed text-zinc-100">
                  {stackText}
                </pre>
              </details>
            )}

            <div className="flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={this.handleReset}
                className="gap-1.5"
              >
                <RotateCcw className="size-3.5" />
                重试当前视图
              </Button>
              {this.props.onGoHome && (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={this.handleGoHome}
                  className="gap-1.5"
                >
                  <Home className="size-3.5" />
                  返回总览
                </Button>
              )}
              <Button type="button" size="sm" onClick={this.handleReload}>
                重载页面
              </Button>
            </div>
          </CardContent>
        </Card>
      </div>
    );
  }
}

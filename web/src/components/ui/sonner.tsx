import { Toaster as Sonner, type ToasterProps } from 'sonner';

function Toaster({ theme = 'dark', ...props }: ToasterProps) {
  return (
    <Sonner
      theme={theme}
      className="toaster group"
      toastOptions={{
        classNames: {
          toast:
            'group toast bg-popover text-popover-foreground border border-border shadow-lg rounded-lg text-xs',
          description: 'text-muted-foreground text-[11px]',
          actionButton: 'bg-primary text-primary-foreground rounded-md text-xs',
          cancelButton: 'bg-muted text-muted-foreground rounded-md text-xs',
        },
      }}
      {...props}
    />
  );
}

export { Toaster };

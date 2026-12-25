import { Button } from "../ui/button.jsx";

export function PromptSuggestions({ prompts, onPrompt, disabled = false }) {
  return (
    <div className="flex w-full min-w-0 flex-wrap justify-center gap-2">
      {prompts.map(([label, prompt]) => (
        <Button
          key={label}
          variant="bordered"
          size="sm"
          rounded="full"
          className="h-auto min-h-10 max-w-full whitespace-normal break-words px-3 py-1.5 text-center font-normal text-muted-foreground"
          disabled={disabled}
          onClick={() => {
            if (!disabled) onPrompt(prompt);
          }}
        >
          {label}
        </Button>
      ))}
    </div>
  );
}

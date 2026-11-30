import {
  forwardRef,
  useId,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type ClipboardEvent,
  type KeyboardEvent
} from 'react'
import { X } from 'lucide-react'

export interface TagInputHandle {
  /** Add the text still in the input box and return the resulting tags. */
  flush(): string[]
}

export const TagInput = forwardRef<
  TagInputHandle,
  {
    value: string[]
    onChange(tags: string[]): void
    suggestions: string[]
    ariaLabel?: string
    placeholder?: string
  }
>(function TagInput(props, ref) {
  const {
    value,
    onChange,
    suggestions,
    ariaLabel = '标签',
    placeholder = '输入标签后按 Enter'
  } = props
  const baseId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [input, setInput] = useState('')
  const [focused, setFocused] = useState(false)
  const [dismissed, setDismissed] = useState(false)
  const [activeIndex, setActiveIndex] = useState(-1)

  const available = useMemo(() => {
    const selected = new Set(value.map(tagKey))
    const query = tagKey(input)
    const result: string[] = []
    for (const raw of suggestions) {
      const suggestion = normalizeTag(raw)
      if (!suggestion) continue
      const key = tagKey(suggestion)
      if (selected.has(key)) continue
      if (query && !key.includes(query)) continue
      selected.add(key)
      result.push(suggestion)
      if (result.length >= 8) break
    }
    return result
  }, [suggestions, value, input])

  const open =
    focused &&
    !dismissed &&
    input.trim().length > 0 &&
    available.length > 0

  useImperativeHandle(
    ref,
    () => ({
      flush() {
        if (input.trim().length === 0) return value
        return commit(input.split(/[,，]/), false)
      }
    }),
    [input, value, onChange]
  )

  function commit(raw: string[], refocus: boolean): string[] {
    const next = addTags(value, raw)
    if (next.length !== value.length) onChange(next)
    setInput('')
    setActiveIndex(-1)
    setDismissed(true)
    if (refocus) inputRef.current?.focus()
    return next
  }

  function handleKeyDown(event: KeyboardEvent<HTMLInputElement>): void {
    if (event.nativeEvent.isComposing) return

    if (event.key === 'Enter') {
      event.preventDefault()
      const suggestion = open ? available[activeIndex] : undefined
      commit(suggestion ? [suggestion] : [input], true)
      return
    }

    if (event.key === ',' || event.key === '，') {
      event.preventDefault()
      commit([input], true)
      return
    }

    if (event.key === 'Backspace' && input.length === 0 && value.length > 0) {
      event.preventDefault()
      onChange(value.slice(0, -1))
      return
    }

    if ((event.key === 'ArrowDown' || event.key === 'ArrowUp') && open) {
      event.preventDefault()
      setActiveIndex(current => {
        if (event.key === 'ArrowDown') {
          return current >= available.length - 1 ? 0 : current + 1
        }
        return current <= 0 ? available.length - 1 : current - 1
      })
      return
    }

    if (event.key === 'Escape' && open) {
      event.preventDefault()
      setDismissed(true)
      setActiveIndex(-1)
    }
  }

  function handlePaste(event: ClipboardEvent<HTMLInputElement>): void {
    const pasted = event.clipboardData.getData('text')
    if (!/[,，\n]/.test(pasted)) return
    event.preventDefault()
    commit(pasted.split(/[,，\n]/), true)
  }

  function commitOnBlur(): void {
    setFocused(false)
    setActiveIndex(-1)
    if (input.trim().length === 0) return
    commit(input.split(/[,，]/), false)
  }

  function removeAt(index: number): void {
    onChange(value.filter((_, tagIndex) => tagIndex !== index))
  }

  return (
    <div className="relative">
      <div
        onClick={event => {
          if (event.target === event.currentTarget) inputRef.current?.focus()
        }}
        className="flex min-h-10 w-full flex-wrap items-center gap-1.5 rounded-[3px] border border-line bg-paper px-2 py-1.5 transition-colors focus-within:border-tea"
      >
        {value.map((tag, index) => (
          <span
            key={`${tagKey(tag)}-${index}`}
            className="inline-flex max-w-full items-center gap-1 rounded-[3px] bg-paper-3 py-1 pl-2 pr-1 text-[11px] leading-none text-ink-2"
          >
            <span className="truncate">{tag}</span>
            <button
              type="button"
              aria-label={`移除标签 ${tag}`}
              onClick={() => removeAt(index)}
              className="flex size-3.5 flex-none items-center justify-center rounded-full text-muted transition-colors hover:bg-ink/10 hover:text-ink"
            >
              <X aria-hidden="true" strokeWidth={2} className="size-2.5" />
            </button>
          </span>
        ))}
        <input
          ref={inputRef}
          role="combobox"
          aria-label={ariaLabel}
          aria-expanded={open}
          aria-controls={open ? `${baseId}-tags` : undefined}
          aria-autocomplete="list"
          aria-activedescendant={
            open && activeIndex >= 0 ? `${baseId}-tag-${activeIndex}` : undefined
          }
          value={input}
          onChange={event => {
            setInput(event.target.value)
            setDismissed(false)
            setActiveIndex(-1)
          }}
          onKeyDown={handleKeyDown}
          onPaste={handlePaste}
          onFocus={() => {
            setFocused(true)
            setDismissed(false)
          }}
          onBlur={commitOnBlur}
          autoComplete="off"
          spellCheck={false}
          placeholder={value.length === 0 ? placeholder : undefined}
          className="min-w-[96px] flex-1 bg-transparent px-1 py-0.5 text-[13px] text-ink outline-none placeholder:text-muted/70"
        />
      </div>

      {open && (
        <ul
          id={`${baseId}-tags`}
          role="listbox"
          aria-label={`${ariaLabel}建议`}
          className="absolute inset-x-0 bottom-[calc(100%+4px)] z-10 max-h-44 overflow-y-auto rounded-[3px] border border-line-2 bg-paper-2 p-1 shadow-menu"
        >
          {available.map((suggestion, index) => (
            <li
              key={tagKey(suggestion)}
              id={`${baseId}-tag-${index}`}
              role="option"
              aria-selected={index === activeIndex}
              onMouseDown={event => event.preventDefault()}
              onClick={() => commit([suggestion], true)}
              onMouseEnter={() => setActiveIndex(index)}
              className={`cursor-pointer rounded-[2px] px-2.5 py-1.5 text-[11.5px] transition-colors ${
                index === activeIndex ? 'bg-ink/10 text-ink' : 'text-ink-2'
              }`}
            >
              {suggestion}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
})

function normalizeTag(value: string): string {
  return value.trim().replace(/\s+/g, ' ')
}

function tagKey(value: string): string {
  return normalizeTag(value).toLocaleLowerCase()
}

function addTags(current: string[], additions: string[]): string[] {
  const next = [...current]
  const seen = new Set(current.map(tagKey))
  for (const raw of additions) {
    const tag = normalizeTag(raw)
    if (!tag) continue
    const key = tagKey(tag)
    if (seen.has(key)) continue
    seen.add(key)
    next.push(tag)
  }
  return next
}

import clsx from "clsx";
import { KeyboardEvent, useEffect, useRef, useState } from "react";

import { useSearchUsers } from "../../custom-hooks/api/users-api";
import { useAppSelector } from "../../redux/hooks";
import { selectCurrentUserDisplayInfo } from "../../redux/slices/current-user-slice";
import styles from "./guarantor-picker.module.scss";

export type GuarantorOption = { name: string; email: string };

type Props = {
  value: GuarantorOption | null;
  onChange: (guarantor: GuarantorOption | null) => void;
};

const LISTBOX_ID = "guarantor-picker-options";

function initials(name: string) {
  return name
    .split(/\s+/)
    .filter(Boolean)
    .slice(-2)
    .map((word) => word[0].toUpperCase())
    .join("");
}

function GuarantorPicker({ value, onChange }: Props) {
  const { searchUsers } = useSearchUsers();
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<GuarantorOption[]>([]);
  const [searchFailed, setSearchFailed] = useState(false);
  const [isOpen, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const inputRef = useRef<HTMLInputElement>(null);
  // after removing the chip, put the cursor back in the search box
  const shouldFocusInput = useRef(false);
  const trimmedQuery = query.trim();
  const self = useAppSelector(selectCurrentUserDisplayInfo);
  // the search leaves you out, so explain why typing your own name finds nothing
  const matchesSelf =
    !!self &&
    [self.name, self.email].some((field) =>
      field?.toLowerCase().includes(trimmedQuery.toLowerCase()),
    );

  // debounce so we don't hit the API on every keystroke
  useEffect(() => {
    if (trimmedQuery.length < 2) {
      setResults([]);
      setSearchFailed(false);
      return;
    }
    let cancelled = false;
    const timer = setTimeout(() => {
      searchUsers(trimmedQuery)
        .then((users) => {
          if (!cancelled) {
            setResults(users);
            setSearchFailed(false);
            setActiveIndex(0);
          }
        })
        .catch((error) => {
          console.error("GET /users/search error:", error);
          if (!cancelled) {
            setResults([]);
            setSearchFailed(true);
          }
        });
    }, 250);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [trimmedQuery, searchUsers]);

  useEffect(() => {
    if (!value && shouldFocusInput.current) {
      shouldFocusInput.current = false;
      inputRef.current?.focus();
    }
  }, [value]);

  const pick = (guarantor: GuarantorOption) => {
    onChange(guarantor);
    setQuery("");
    setResults([]);
    setOpen(false);
  };

  if (value) {
    return (
      <div className={styles.chip}>
        <span className={styles.avatar} aria-hidden="true">
          {initials(value.name)}
        </span>
        <span className={styles.chipName}>{value.name}</span>
        <span className={styles.email}>{value.email}</span>
        <button
          type="button"
          className={styles.remove}
          aria-label={`Remove ${value.name} as guarantor`}
          onClick={() => {
            shouldFocusInput.current = true;
            onChange(null);
          }}
        >
          ×
        </button>
      </div>
    );
  }

  const showMenu = isOpen && trimmedQuery.length >= 2;

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "ArrowDown" && results.length) {
      event.preventDefault();
      setOpen(true);
      setActiveIndex((index) => (index + 1) % results.length);
    } else if (event.key === "ArrowUp" && results.length) {
      event.preventDefault();
      setActiveIndex((index) => (index - 1 + results.length) % results.length);
    } else if (event.key === "Enter") {
      // never submit the surrounding form from this box
      event.preventDefault();
      if (showMenu && results[activeIndex]) {
        pick(results[activeIndex]);
      }
    } else if (event.key === "Escape") {
      setOpen(false);
    }
  };

  return (
    <div className={styles.picker}>
      <div className="ui fluid input">
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={showMenu}
          aria-controls={LISTBOX_ID}
          aria-activedescendant={
            showMenu && results.length
              ? `${LISTBOX_ID}-${activeIndex}`
              : undefined
          }
          aria-label="Search for a guarantor by username or email"
          placeholder="Type a username or email"
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
          onBlur={() => setOpen(false)}
          onKeyDown={onKeyDown}
        />
      </div>

      {showMenu && (
        <ul id={LISTBOX_ID} role="listbox" className={styles.menu}>
          {results.length ? (
            results.map((person, index) => (
              <li
                key={person.email}
                id={`${LISTBOX_ID}-${index}`}
                role="option"
                aria-selected={index === activeIndex}
                className={clsx(
                  styles.option,
                  index === activeIndex && styles.active,
                )}
                // mousedown, not click, so it fires before the input's blur closes the menu
                onMouseDown={(event) => {
                  event.preventDefault();
                  pick(person);
                }}
                onMouseEnter={() => setActiveIndex(index)}
              >
                <span className={styles.avatar} aria-hidden="true">
                  {initials(person.name)}
                </span>
                <span>
                  <div>{person.name}</div>
                  <div className={styles.email}>{person.email}</div>
                </span>
              </li>
            ))
          ) : (
            <li className={styles.empty}>
              {searchFailed
                ? "Couldn't search right now. Please try again."
                : matchesSelf
                  ? "You can't be your own guarantor"
                  : "No user found"}
            </li>
          )}
        </ul>
      )}
    </div>
  );
}

export default GuarantorPicker;

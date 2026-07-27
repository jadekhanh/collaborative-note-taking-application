import { useState } from "react";

// list of page icons
const PAGE_ICONS = [
  "📄",
  "📝",
  "📓",
  "📚",
  "📌",
  "⭐",
  "💡",
  "🎯",
  "🚀",
  "💼",
  "🧠",
  "📊",
  "🗂️",
  "📎",
  "✅",
  "🔥",
  "💬",
  "🎨",
  "🛠️",
  "🌱",
];

// PageIconPicker component
const PageIconPicker = ({ icon = "", canEdit = false, onIconChange }) => {
  const [isOpen, setIsOpen] = useState(false);

  // if user does not have edit permissions, show the current icon
  if (!canEdit) {
    return <span className="page-icon-display">{icon || "📄"}</span>;
  }

  return (
    <div className="page-icon-picker">
      <button
        type="button"
        className="page-icon-button"
        onClick={() => setIsOpen((current) => !current)}
        aria-label="Change page icon"
      >
        {icon || "📄"}
      </button>

      {isOpen && (
        <div className="page-icon-menu">
          {PAGE_ICONS.map((emoji) => (
            <button
              key={emoji}
              type="button"
              className={`page-icon-option ${icon === emoji ? "selected" : ""}`}
              onClick={() => {
                onIconChange(emoji);
                setIsOpen(false);
              }}
            >
              {emoji}
            </button>
          ))}

          <button
            type="button"
            className="page-icon-clear"
            onClick={() => {
              onIconChange("");
              setIsOpen(false);
            }}
          >
            Remove icon
          </button>
        </div>
      )}
    </div>
  );
};

export default PageIconPicker;

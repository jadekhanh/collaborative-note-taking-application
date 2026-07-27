import { useRef } from "react";

/**
 * Displays the page cover image and lets editors upload or remove it
 * coverImageUrl - URL of the current cover image
 * canEdit - whether the current user has edit permissions
 * onUploadCover - callback to upload the selected image file to the server
 * onRemoveCover - callback to remove the current cover image
 */
const PageCover = ({
  coverImageUrl = "",
  canEdit = false,
  onUploadCover, // called by Editor to upload the selected image file to the server
  onRemoveCover,
}) => {
  const fileInputRef = useRef(null);

  // Reads the chosen file from the hidden input and passes it to onUploadCover
  const handleFileChange = async (event) => {
    const file = event.target.files?.[0];

    if (!file || !onUploadCover) {
      return;
    }

    await onUploadCover(file);
    event.target.value = "";
  };

  return (
    <div className={`page-cover ${coverImageUrl ? "has-cover" : ""}`}>
      {coverImageUrl ? (
        <img
          src={coverImageUrl}
          alt="Page cover"
          className="page-cover-image"
        />
      ) : (
        canEdit && <div className="page-cover-placeholder">No cover image</div>
      )}

      {canEdit && (
        <div className="page-cover-actions">
          <button type="button" onClick={() => fileInputRef.current?.click()}>
            {coverImageUrl ? "Change cover" : "Add cover"}
          </button>

          {coverImageUrl && (
            <button type="button" onClick={onRemoveCover}>
              Remove cover
            </button>
          )}

          <input
            ref={fileInputRef}
            type="file"
            accept="image/*"
            hidden
            onChange={handleFileChange}
          />
        </div>
      )}
    </div>
  );
};

export default PageCover;

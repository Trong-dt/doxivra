import JSZip from "jszip";
import { useRef, useState, useEffect } from "react";
import { PDFDocument } from "pdf-lib";
import "./App.css";

const tools = [
  {
    icon: "⇄",
    name: "Merge PDF",
    description: "Gộp nhiều tệp PDF thành một tài liệu.",
    color: "blue",
    available: true,
  },
  {
    icon: "✂",
    name: "Split PDF",
    description: "Tách PDF theo trang hoặc khoảng trang.",
    color: "purple",
    available: true
  },
  {
    icon: "▧",
    name: "Image to PDF",
    description: "Chuyển hình ảnh thành tài liệu PDF.",
    color: "orange",
  },
];

function formatSize(bytes) {
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }

  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function App() {
  const fileInput = useRef(null);

  const [page, setPage] = useState("home");
  const [files, setFiles] = useState([]);
  const [isDragging, setIsDragging] = useState(false);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [isProcessing, setIsProcessing] = useState(false);
  const [resultUrl, setResultUrl] = useState("");
  useEffect(() => {
    return () => {
      if (resultUrl) {
        URL.revokeObjectURL(resultUrl);
      }
    };
  }, [resultUrl]);
  const [resultName, setResultName] = useState("");
  const [splitMode, setSplitMode] = useState("pages");
  const [pageRanges, setPageRanges] = useState("");
  const fileHashesRef = useRef(new WeakMap());

  const isHashingRef = useRef(false);
  const [isHashing, setIsHashing] = useState(false);

  const hashWorkerRef = useRef(null);
  const hashQueueRef = useRef([]);
  const isQueueRunningRef = useRef(false);
  const hashJobIdRef = useRef(0);
  const cancelHashingRef = useRef(null);
  const activeRejectRef = useRef(null);
  const filesRef = useRef([]);

  function updateFiles(updater) {
    const nextFiles =
      typeof updater === "function"
        ? updater(filesRef.current)
        : updater;

    filesRef.current = nextFiles;
    setFiles(nextFiles);
  }

  function removeFile(index) {
    updateFiles((currentFiles) =>
      currentFiles.filter((_, i) => i !== index)
    );

    clearResult();
    setError("");
    setStatus("");
  }

  function clearResult() {
    setResultUrl("");
    setResultName("");
  }

  function openMerge() {
    setPage("merge");
    setError("");
    setStatus("");
  }

  function openSplit() {
    setPage("split");
    cancelHashing();
    updateFiles([]);
    clearResult();
    setError("");
    setStatus("");
    setSplitMode("pages");
    setPageRanges("");
  }

  function goHome() {
    clearResult();
    cancelHashing();
    updateFiles([]);
    setError("");
    setStatus("");
    setPage("home");
  }

  async function addFiles(selectedFiles) {
    if (isProcessing) return;

    const incoming = Array.from(selectedFiles);

    const validFiles = incoming.filter(
      (file) =>
        file.type === "application/pdf" ||
        file.name.toLowerCase().endsWith(".pdf")
    );

    if (validFiles.length !== incoming.length) {
      setError("Một số tệp không phải PDF và đã bị bỏ qua.");
    } else if (validFiles.length > 0) {
      setError("");
    }

    if (validFiles.length === 0) return;

    // Mỗi lần chọn/thả tệp tạo thành một nhóm trong hàng đợi
    hashQueueRef.current.push(validFiles);

    // Nếu hàng đợi chưa chạy, khởi động xử lý
    if (!isQueueRunningRef.current) {
      void processHashQueue();
    }
  }

  async function processHashQueue() {
    if (isQueueRunningRef.current) return;

    isQueueRunningRef.current = true;
    isHashingRef.current = true;
    setIsHashing(true);

    // Mỗi lượt xử lý có một mã riêng để nhận biết khi bị hủy
    const jobId = hashJobIdRef.current;

    try {
      while (
        hashQueueRef.current.length > 0 &&
        jobId === hashJobIdRef.current
      ) {
        const batch = hashQueueRef.current.shift();
        let worker;
        let rejectCurrent = null;

        try {
          worker = new Worker(
            new URL("./hashWorker.js", import.meta.url),
            { type: "module" }
          );

          hashWorkerRef.current = worker;

          setStatus("Đang kiểm tra nội dung PDF...");

          const results = await new Promise((resolve, reject) => {
            const rejectJob = (error) => {
              reject(error);
            };

            rejectCurrent = rejectJob;
            activeRejectRef.current = rejectJob;

            worker.onmessage = (event) => {
              if (jobId !== hashJobIdRef.current) return;
              if (hashWorkerRef.current !== worker) return;

              const data = event.data;
              if (data.requestId !== jobId) return;

              if (data.type === "progress") {
                setStatus(
                  `Đang kiểm tra PDF: ${data.completed}/${data.total}`
                );
              }

              if (data.type === "done") {
                if (activeRejectRef.current === rejectJob) {
                  activeRejectRef.current = null;
                }

                resolve(data.results);
              }

              if (data.type === "error") {
                rejectJob(
                  new Error(data.message || "Không thể kiểm tra PDF.")
                );
              }
            };

            worker.onerror = () => {
              if (jobId !== hashJobIdRef.current) return;

              rejectJob(
                new Error("Không thể kiểm tra nội dung PDF.")
              );
            };

            worker.postMessage({
              requestId: jobId,
              files: batch,
              chunkSize: 4 * 1024 * 1024,
            });
          });

          // Không xử lý kết quả nếu lượt này đã bị hủy
          if (jobId !== hashJobIdRef.current) break;

          // Lấy hash của những tệp hiện còn trong danh sách
          const knownHashes = new Set(
            filesRef.current
              .map((file) => fileHashesRef.current.get(file))
              .filter(Boolean)
          );

          const uniqueFiles = [];

          results.forEach((result, index) => {
            const file = batch[index];

            if (!result?.hash) return;

            if (!knownHashes.has(result.hash)) {
              knownHashes.add(result.hash);
              uniqueFiles.push(file);
              fileHashesRef.current.set(file, result.hash);
            }
          });

          if (uniqueFiles.length > 0) {
            clearResult();

            updateFiles((current) => [
              ...current,
              ...uniqueFiles,
            ]);
          }

          const duplicateCount = batch.length - uniqueFiles.length;

          setStatus(
            duplicateCount > 0
              ? `Đã thêm ${uniqueFiles.length} PDF, bỏ qua ${duplicateCount} PDF trùng nội dung`
              : `Đã thêm ${uniqueFiles.length} PDF`
          );
        } catch (error) {
          if (
            error.name !== "AbortError" &&
            jobId === hashJobIdRef.current
          ) {
            setError(
              error.message || "Không thể kiểm tra nội dung PDF!"
            );
          }
        } finally {
          if (worker) {
            worker.onmessage = null;
            worker.onerror = null;
            worker.terminate();
          }

          if (hashWorkerRef.current === worker) {
            hashWorkerRef.current = null;
          }

          if (activeRejectRef.current === rejectCurrent) {
            activeRejectRef.current = null;
          }
        }
      }
    } finally {
      if (jobId === hashJobIdRef.current) {
        isQueueRunningRef.current = false;
        isHashingRef.current = false;
        setIsHashing(false);
      }
    }
  }

  function moveFile(index, direction) {
    const newIndex = index + direction;

    if (newIndex < 0 || newIndex >= files.length) {
      return;
    }

    clearResult();

    updateFiles((current) => {
      const updated = [...current];

      [updated[index], updated[newIndex]] = [
        updated[newIndex],
        updated[index],
      ];

      return updated;
    });
  }

  async function mergePdfs() {
    if (isProcessing) return;

    if (isHashingRef.current) {
      setError("Vui lòng đợi kiểm tra PDF hoàn tất trước khi gộp.");
      return;
    }

    const filesToMerge = [...filesRef.current];

    if (filesToMerge.length < 2) {
      setError("Vui lòng chọn ít nhất 2 tệp PDF để gộp.");
      return;
    }

    setIsProcessing(true);
    setError("");
    setStatus("Đang xử lý các tệp PDF...");
    clearResult();

    try {
      const mergedPdf = await PDFDocument.create();

      for (const file of filesToMerge) {
        let bytes = await file.arrayBuffer();
        let sourcePdf = await PDFDocument.load(bytes);

        const copiedPages = await mergedPdf.copyPages(
          sourcePdf,
          sourcePdf.getPageIndices()
        );

        copiedPages.forEach((page) => mergedPdf.addPage(page));

        sourcePdf = null;
        bytes = null;
      }

      const pdfBytes = await mergedPdf.save();
      const blob = new Blob([pdfBytes], {
        type: "application/pdf",
      });

      const url = URL.createObjectURL(blob);
      const outputName = "DOXIVRA-Merged.pdf";

      setResultUrl(url);
      setResultName(outputName);
      setStatus("Gộp PDF thành công!");
    } catch (err) {
      console.error("PDF merge error:", err);
      setError(
        "Không thể gộp PDF. Tệp có thể bị lỗi, được bảo vệ bằng mật khẩu hoặc không được hỗ trợ."
      );
      setStatus("");
    } finally {
      setIsProcessing(false);
    }
  }

  async function splitPdf() {
    if (isProcessing) return;

    if (isHashingRef.current) {
      setError("Vui lòng đợi kiểm tra PDF hoàn tất trước khi tách.");
      return;
    }

    const filesToSplit = [...filesRef.current];

    if (filesToSplit.length !== 1) {
      setError("Vui lòng chọn đúng 1 tệp PDF để tách.");
      return;
    }

    setIsProcessing(true);
    setError("");
    setStatus("Đang xử lý PDF...");
    clearResult();

    try {
      const file = filesToSplit[0];
      let bytes = await file.arrayBuffer();
      let sourcePdf = await PDFDocument.load(bytes);
      const totalPages = sourcePdf.getPageCount();

      const baseName = file.name.replace(/\.pdf$/i, "");
      let outputBlob;
      let outputName;

      if (splitMode === "pages") {
        const zip = new JSZip();

        for (let i = 0; i < totalPages; i++) {
          const outputPdf = await PDFDocument.create();
          const [copiedPage] = await outputPdf.copyPages(
            sourcePdf,
            [i]
          );

          outputPdf.addPage(copiedPage);

          const pdfBytes = await outputPdf.save();

          zip.file(
            `${baseName}-Page-${i + 1}.pdf`,
            pdfBytes
          );
        }

        sourcePdf = null;
        bytes = null;

        outputBlob = await zip.generateAsync({
          type: "blob",
        });

        outputName = `${baseName}-Split.zip`;
      } else {
        const ranges = pageRanges
          .split(",")
          .map((item) => item.trim())
          .filter(Boolean);

        if (ranges.length === 0) {
          throw new Error("Vui lòng nhập khoảng trang cần tách.");
        }

        const parsedRanges = ranges.map((range) => {
          const match = range.match(/^(\d+)(?:\s*-\s*(\d+))?$/);

          if (!match) {
            throw new Error(
              `Khoảng trang "${range}" không hợp lệ.`
            );
          }

          const start = Number(match[1]);
          const end = Number(match[2] || match[1]);

          if (
            start < 1 ||
            end > totalPages ||
            start > end
          ) {
            throw new Error(
              `Khoảng trang "${range}" vượt ngoài phạm vi 1-${totalPages}.`
            );
          }

          return { start, end };
        });

        // Không cho phép các khoảng trang bị chồng lấn.
        const usedPages = new Set();

        for (const range of parsedRanges) {
          for (let page = range.start; page <= range.end; page++) {
            if (usedPages.has(page)) {
              throw new Error(
                `Trang ${page} xuất hiện trong nhiều khoảng trang.`
              );
            }

            usedPages.add(page);
          }
        }

        if (parsedRanges.length === 1) {
          const range = parsedRanges[0];

          const outputPdf = await PDFDocument.create();

          const pageIndices = Array.from(
            { length: range.end - range.start + 1 },
            (_, index) => range.start - 1 + index
          );

          const copiedPages = await outputPdf.copyPages(
            sourcePdf,
            pageIndices
          );

          copiedPages.forEach((page) => {
            outputPdf.addPage(page);
          });

          const pdfBytes = await outputPdf.save();

          outputBlob = new Blob(
            [pdfBytes],
            { type: "application/pdf" }
          );

          outputName = `${baseName}-Pages-${range.start}-${range.end}.pdf`;

          sourcePdf = null;
          bytes = null;
        } else {
          const zip = new JSZip();

          for (const range of parsedRanges) {
            const outputPdf = await PDFDocument.create();

            const pageIndices = Array.from(
              { length: range.end - range.start + 1 },
              (_, index) => range.start - 1 + index
            );

            const copiedPages = await outputPdf.copyPages(
              sourcePdf,
              pageIndices
            );

            copiedPages.forEach((page) => {
              outputPdf.addPage(page);
            });

            const pdfBytes = await outputPdf.save();

            zip.file(
              `${baseName}-Pages-${range.start}-${range.end}.pdf`,
              pdfBytes
            );
          }

          sourcePdf = null;
          bytes = null;

          outputBlob = await zip.generateAsync({
            type: "blob",
          });

          outputName = `${baseName}-Split.zip`;
        }
      }

      const url = URL.createObjectURL(outputBlob);

      setResultUrl(url);
      setResultName(outputName);
      setStatus("Tách PDF thành công!");
    } catch (err) {
      console.error("PDF split error:", err);

      setError(
        err.message ||
        "Không thể tách PDF. Tệp có thể bị lỗi hoặc được bảo vệ bằng mật khẩu."
      );

      setStatus("");
    } finally {
      setIsProcessing(false);
    }
  }

  function downloadResult() {
    if (!resultUrl) return;

    const link = document.createElement("a");
    link.href = resultUrl;
    link.download = resultName;
    document.body.appendChild(link);
    link.click();
    link.remove();
  }

  function cancelHashing() {
    // Vô hiệu hóa lượt xử lý hiện tại
    hashJobIdRef.current += 1;

    // Xóa các nhóm tệp đang chờ
    hashQueueRef.current = [];

    // Ngắt Worker đang chạy
    const worker = hashWorkerRef.current;

    if (worker) {
      worker.onmessage = null;
      worker.onerror = null;
      worker.terminate();
      hashWorkerRef.current = null;
    }

    // Kết thúc Promise đang chờ
    const reject = activeRejectRef.current;
    activeRejectRef.current = null;

    if (reject) {
      const error = new Error("Đã hủy kiểm tra PDF.");
      error.name = "AbortError";
      reject(error);
    }

    isQueueRunningRef.current = false;
    isHashingRef.current = false;

    setIsHashing(false);
    setStatus("Đã hủy kiểm tra PDF.");
  }

  return (
    <div className="app">
      <header className="header">
        <a className="brand" href="#" onClick={goHome}>
          <span className="brand-icon">D</span>
          <span>DOXIVRA</span>
        </a>

        <nav className="nav">
          <a href="#" onClick={goHome}>Trang chủ</a>
          <a href={page === "merge" ? "#merge-tools" : page === "split" ? "#split-tools" : "#tools"}>
            Công cụ
          </a>
          <a href={page === "home" ? "#workflow" : "/#workflow"}>
            Xử lý hàng loạt
          </a>

          <a href={page === "home" ? "#about" : "/#about"}>
            Giới thiệu
          </a>
        </nav>

        <button className="language-button">VI⌄</button>
      </header>

      {page === "home" ? (
        <main>
          <section className="hero">
            <div className="hero-content">
              <div className="eyebrow">
                <span className="eyebrow-dot" />
                PDF TOOLS · MADE SIMPLE
              </div>

              <h1>
                Làm việc với PDF.
                <br />
                <span>Đơn giản hơn.</span>
              </h1>

              <p className="hero-description">
                Công cụ PDF tiện lợi cho công việc hằng ngày.
                Xử lý tài liệu nhanh chóng, kể cả khi bạn có
                hàng chục tệp cần thao tác.
              </p>

              <div className="hero-points">
                <span>✓ Không cần tài khoản</span>
                <span>✓ Dễ sử dụng</span>
                <span>✓ Ưu tiên quyền riêng tư</span>
              </div>
            </div>

            <div className="upload-card">
              <div
                className={`dropzone ${isDragging ? "dragging" : ""}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={() => setIsDragging(false)}
                onDrop={(event) => {
                  event.preventDefault();
                  setIsDragging(false);
                  addFiles(event.dataTransfer.files);
                  openMerge();
                }}
                onClick={openMerge}
                role="button"
                tabIndex={0}
              >
                <div className="upload-icon">↑</div>
                <h3>Bắt đầu xử lý PDF</h3>
                <p>Chọn công cụ và tải tài liệu của bạn</p>
                <button
                  className="primary-button"
                  onClick={(event) => {
                    event.stopPropagation();
                    openMerge();
                  }}
                >
                  Gộp nhiều tệp PDF
                </button>
                <span className="upload-note">
                  Xử lý trực tiếp trên trình duyệt
                </span>
              </div>
            </div>
          </section>

          <section className="tools-section" id="tools">
            <div className="section-heading">
              <div>
                <span className="section-label">PDF ESSENTIALS</span>
                <h2>Công cụ PDF phổ biến</h2>
                <p>Mọi thứ bạn cần để xử lý tài liệu PDF hằng ngày.</p>
              </div>
              <a href="#tools" className="view-all">
                Tất cả công cụ →
              </a>
            </div>

            <div className="tools-grid">
              {tools.map((tool) => (
                <button
                  className="tool-card"
                  key={tool.name}
                  onClick={() => {
                    if (tool.name === "Merge PDF") openMerge();
                    if (tool.name === "Split PDF") openSplit();
                  }}
                  disabled={!tool.available}
                >
                  <span className={`tool-icon ${tool.color}`}>
                    {tool.icon}
                  </span>
                  <strong>{tool.name}</strong>
                  <span className="tool-description">
                    {tool.description}
                  </span>
                  <span className="tool-arrow">
                    {tool.available ? "→" : "Sắp ra mắt"}
                  </span>
                </button>
              ))}
            </div>
          </section>

          <section className="workflow-section" id="workflow">
            <div className="workflow-content">
              <span className="section-label">WORK SMARTER</span>
              <h2>
                Nhiều tệp hơn.
                <br />
                Ít thao tác hơn.
              </h2>
              <p>
                Đừng mất thời gian xử lý từng tài liệu một.
                DOXIVRA hướng đến quy trình làm việc với nhiều
                tệp PDF trong cùng một lần thao tác.
              </p>
            </div>

            <div className="workflow-visual">
              <div className="workflow-file">
                PDF <span>Document_01.pdf</span>
              </div>
              <div className="workflow-file">
                PDF <span>Document_02.pdf</span>
              </div>
              <div className="workflow-file">
                PDF <span>Document_03.pdf</span>
              </div>
              <div className="workflow-arrow">↓</div>
              <div className="workflow-result">
                <span>PDF</span>
                <strong>Combined document</strong>
                <small>Sẵn sàng tải xuống</small>
              </div>
            </div>
          </section>

          <section className="about-section" id="about">
            <span className="section-label">BUILT FOR DOCUMENTS</span>
            <h2>Tập trung vào công việc của bạn.</h2>
            <p>
              Từ những tệp PDF thông thường đến tài liệu tiếng Việt,
              DOXIVRA hướng đến trải nghiệm xử lý tài liệu đơn giản,
              hiệu quả và dễ tiếp cận.
            </p>
          </section>
        </main>
      ) : page === "merge" ? (
        <main className="merge-page" id="merge-tools">
          <div className="merge-breadcrumb">
            <button onClick={goHome}>Trang chủ</button>
            <span>/</span>
            <span>Merge PDF</span>
          </div>

          <div className="merge-heading">
            <span className="section-label">PDF ESSENTIALS</span>
            <h1>Gộp PDF</h1>
            <p>
              Kết hợp nhiều tệp PDF thành một tài liệu duy nhất.
              Sắp xếp thứ tự trước khi gộp.
            </p>
          </div>

          <div className="merge-workspace">
            <section className="merge-panel">
              <div className="merge-panel-header">
                <div>
                  <h2>Tệp của bạn</h2>
                  <p>
                    {files.length} tệp đã chọn
                  </p>
                </div>

                <button
                  className="add-files-button"
                  onClick={() => fileInput.current?.click()}
                  disabled={isProcessing}
                >
                  + Thêm tệp
                </button>

                <input
                  ref={fileInput}
                  type="file"
                  accept=".pdf,application/pdf"
                  multiple
                  hidden
                  disabled={isProcessing}
                  onChange={(event) => {
                    addFiles(event.target.files);
                    event.target.value = "";
                  }}
                />
              </div>

              <div
                className={`merge-dropzone ${isDragging ? "dragging" : ""}`}
                onDragOver={(event) => {
                  event.preventDefault();
                  setIsDragging(true);
                }}
                onDragLeave={(event) => {
                  if (!event.currentTarget.contains(event.relatedTarget)) {
                    setIsDragging(false);
                  }
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  setIsDragging(false);
                  addFiles(event.dataTransfer.files);
                }}
              >
                {files.length === 0 ? (
                  <div className="merge-empty">
                    <div className="upload-icon">↑</div>
                    <strong>Kéo thả tệp PDF vào đây</strong>
                    <span>Hoặc nhấn nút Thêm tệp ở phía trên</span>
                  </div>
                ) : (
                  <div className="merge-file-list">
                    {files.map((file, index) => (
                      <div
                        className="merge-file-row"
                        key={`${file.name}-${file.lastModified}-${index}`}
                      >
                        <span className="file-icon">PDF</span>

                        <div className="file-info">
                          <strong>{file.name}</strong>
                          <small>{formatSize(file.size)}</small>
                        </div>

                        <div className="file-actions">
                          <button
                            onClick={() => moveFile(index, -1)}
                            disabled={index === 0 || isProcessing}
                            title="Di chuyển lên"
                          >
                            ↑
                          </button>
                          <button
                            onClick={() => moveFile(index, 1)}
                            disabled={
                              index === files.length - 1 || isProcessing
                            }
                            title="Di chuyển xuống"
                          >
                            ↓
                          </button>
                          <button
                            onClick={() => removeFile(index)}
                            disabled={isProcessing}
                            title="Xóa tệp"
                            className="delete-file"
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="merge-footer">
                <span>
                  {files.length < 2
                    ? "Cần ít nhất 2 tệp PDF để gộp"
                    : `${files.length} tệp sẽ được gộp theo thứ tự bên trên`}
                </span>

                <button
                  className="primary-button merge-button"
                  onClick={mergePdfs}
                  disabled={files.length < 2 || isProcessing}
                >
                  {isProcessing ? "Đang gộp PDF..." : "Gộp PDF"}
                </button>
              </div>

              {error && (
                <div className="merge-message error-message">
                  {error}
                </div>
              )}

              {isHashing && (
                <button
                  type="button"
                  className="cancel-hashing-button"
                  onClick={cancelHashing}
                >
                  Hủy kiểm tra
                </button>
              )}

              {status && (
                <div className="merge-message success-message">
                  {status}
                </div>
              )}

              {resultUrl && (
                <div className="result-panel">
                  <div className="result-info">
                    <span className="result-check">✓</span>
                    <div>
                      <strong>{resultName}</strong>
                      <small>PDF đã được tạo thành công</small>
                    </div>
                  </div>

                  <button
                    className="download-button"
                    onClick={downloadResult}
                  >
                    ↓ Tải PDF
                  </button>
                </div>
              )}
            </section>

            <aside className="merge-sidebar">
              <h3>Cách sử dụng</h3>
              <ol>
                <li>Chọn ít nhất 2 tệp PDF.</li>
                <li>Sắp xếp thứ tự tài liệu.</li>
                <li>Nhấn Gộp PDF để bắt đầu.</li>
                <li>Tải xuống tệp kết quả.</li>
              </ol>

              <div className="privacy-note">
                <strong>Quyền riêng tư</strong>
                <p>
                  Việc gộp PDF được thực hiện ngay trên trình duyệt.
                  Tệp của bạn không được tải lên máy chủ DOXIVRA.
                </p>
              </div>
            </aside>
          </div>
        </main>
      ) : (
        <main className="merge-page" id="split-tools">
          <div className="merge-breadcrumb">
            <button onClick={goHome}>Trang chủ</button>
            <span>/</span>
            <span>Split PDF</span>
          </div>

          <div className="merge-heading">
            <span className="section-label">PDF ESSENTIALS</span>
            <h1>Tách PDF</h1>
            <p>
              Tách tài liệu PDF thành từng trang riêng biệt
              hoặc trích xuất những khoảng trang bạn cần.
            </p>
          </div>

          <div className="merge-workspace">
            <section className="merge-panel">
              <div className="merge-panel-header">
                <div>
                  <h2>Tệp của bạn</h2>
                  <p>{files.length} tệp đã chọn</p>
                </div>

                <button
                  className="add-files-button"
                  onClick={() => fileInput.current?.click()}
                >
                  + Chọn PDF
                </button>

                <input
                  ref={fileInput}
                  type="file"
                  accept=".pdf,application/pdf"
                  hidden
                  onChange={(event) => {
                    addFiles(event.target.files);
                    event.target.value = "";
                  }}
                />
              </div>

              <div
                className="merge-dropzone"
                onDragOver={(event) => event.preventDefault()}
                onDrop={(event) => {
                  event.preventDefault();
                  addFiles(event.dataTransfer.files);
                }}
              >
                {files.length === 0 ? (
                  <div className="merge-empty">
                    <div className="upload-icon">↑</div>
                    <strong>Kéo thả tệp PDF vào đây</strong>
                    <span>Hoặc nhấn nút Chọn PDF phía trên</span>
                  </div>
                ) : (
                  <div className="merge-file-list">
                    {files.map((file, index) => (
                      <div
                        className="merge-file-row"
                        key={`${file.name}-${file.lastModified}-${index}`}
                      >
                        <span className="file-icon">PDF</span>

                        <div className="file-info">
                          <strong>{file.name}</strong>
                          <small>{formatSize(file.size)}</small>
                        </div>

                        <div className="file-actions">
                          <button
                            onClick={() => removeFile(index)}
                            disabled={isProcessing}
                            title="Xóa tệp"
                            className="delete-file"
                          >
                            ×
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="split-options">
                <h3>Phương thức tách</h3>

                <label className="split-option">
                  <input
                    type="radio"
                    name="splitMode"
                    checked={splitMode === "pages"}
                    onChange={() => setSplitMode("pages")}
                  />
                  <span>
                    <strong>Tách từng trang</strong>
                    <small>
                      Mỗi trang được lưu thành một tệp PDF riêng.
                    </small>
                  </span>
                </label>

                <label className="split-option">
                  <input
                    type="radio"
                    name="splitMode"
                    checked={splitMode === "ranges"}
                    onChange={() => setSplitMode("ranges")}
                  />
                  <span>
                    <strong>Tách theo khoảng trang</strong>
                    <small>
                      Chọn những trang muốn trích xuất.
                    </small>
                  </span>
                </label>

                {splitMode === "ranges" && (
                  <div className="split-range">
                    <label htmlFor="pageRanges">
                      Khoảng trang
                    </label>
                    <input
                      id="pageRanges"
                      type="text"
                      value={pageRanges}
                      onChange={(event) =>
                        setPageRanges(event.target.value)
                      }
                      placeholder="Ví dụ: 1-3, 5-7, 10"
                      disabled={isProcessing}
                    />
                    <small>
                      Dùng dấu phẩy để phân tách nhiều khoảng trang.
                    </small>
                  </div>
                )}
              </div>

              <div className="merge-footer">
                <span>
                  {files.length !== 1
                    ? "Chọn đúng 1 tệp PDF để tách"
                    : "Sẵn sàng xử lý tài liệu PDF"}
                </span>

                <button
                  className="primary-button merge-button"
                  onClick={splitPdf}
                  disabled={files.length !== 1 || isProcessing}
                >
                  {isProcessing ? "Đang tách PDF..." : "Tách PDF"}
                </button>
              </div>

              {error && (
                <div className="merge-message error-message">
                  {error}
                </div>
              )}

              {isHashing && (
                <button
                  type="button"
                  className="cancel-hashing-button"
                  onClick={cancelHashing}
                >
                  Hủy kiểm tra
                </button>
              )}

              {resultUrl && (
                <div className="result-panel">
                  <div className="result-info">
                    <span className="result-check">✓</span>
                    <div>
                      <strong>{resultName}</strong>
                      <small>Đã tạo kết quả thành công</small>
                    </div>
                  </div>

                  <button
                    className="download-button"
                    onClick={downloadResult}
                  >
                    ↓ Tải xuống
                  </button>
                </div>
              )}
            </section>

            <aside className="merge-sidebar">
              <h3>Cách sử dụng</h3>
              <ol>
                <li>Chọn một tệp PDF.</li>
                <li>Chọn phương thức tách.</li>
                <li>Nhập khoảng trang nếu cần.</li>
                <li>Nhấn Tách PDF và tải kết quả.</li>
              </ol>

              <div className="privacy-note">
                <strong>Quyền riêng tư</strong>
                <p>
                  Việc tách PDF được thực hiện ngay trên trình duyệt.
                  Tệp của bạn không được tải lên máy chủ DOXIVRA.
                </p>
              </div>
            </aside>
          </div>
        </main>
      )}

      <footer className="footer">
        <a className="brand" href="#" onClick={goHome}>
          <span className="brand-icon">D</span>
          <span>DOXIVRA</span>
        </a>
        <span>© 2026 DOXIVRA. All rights reserved.</span>
      </footer>
    </div>
  );
}

export default App;

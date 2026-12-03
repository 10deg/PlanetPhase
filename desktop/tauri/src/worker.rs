use serde::Deserialize;
use serde_json::Value;
use std::{
    fs::{self, OpenOptions},
    io::{self, BufRead, BufReader, BufWriter, Write},
    path::Path,
    process::{Child, ChildStdin, ChildStdout, Command, Stdio},
    sync::{mpsc, Mutex},
    thread,
    time::Duration,
};
use tokio::{sync::oneshot, time::timeout};

type Reply = Result<Value, String>;

#[derive(Deserialize)]
struct WorkerReply {
    id: u64,
    result: Option<Value>,
    error: Option<String>,
}

struct Job {
    request: Value,
    reply: oneshot::Sender<Reply>,
}

pub struct Worker {
    child: Mutex<Child>,
    jobs: mpsc::Sender<Job>,
}

impl Worker {
    pub fn start(
        python: &Path,
        script: &Path,
        bundle: &Path,
        profile: &Path,
        portable: &Path,
    ) -> io::Result<Self> {
        fs::create_dir_all(profile)?;
        let stderr = OpenOptions::new()
            .create(true)
            .append(true)
            .open(profile.join("backend.log"))?;
        let mut command = Command::new(python);
        command
            .arg("-B")
            .arg(script)
            .arg("--bundle")
            .arg(bundle)
            .arg("--user-dir")
            .arg(profile)
            .arg("--portable-package")
            .arg(portable)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(stderr);
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000); // CREATE_NO_WINDOW
        }
        let mut child = command.spawn()?;
        let input = child.stdin.take().expect("piped stdin");
        let output = child.stdout.take().expect("piped stdout");
        let (jobs, queue) = mpsc::channel();
        thread::spawn(move || run_queue(input, output, queue));
        Ok(Self {
            child: Mutex::new(child),
            jobs,
        })
    }

    pub async fn request(&self, request: Value, wait: Duration) -> Reply {
        let (reply, received) = oneshot::channel();
        self.jobs
            .send(Job { request, reply })
            .map_err(|_| "离线数据进程已退出")?;
        timeout(wait, received)
            .await
            .map_err(|_| "等待离线数据超时")?
            .map_err(|_| "离线数据进程已退出")?
    }

    pub fn stop(&self) {
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

impl Drop for Worker {
    fn drop(&mut self) {
        self.stop();
    }
}

fn run_queue(input: ChildStdin, output: ChildStdout, jobs: mpsc::Receiver<Job>) {
    let mut input = BufWriter::new(input);
    let mut output = BufReader::new(output);
    let mut id = 0;
    for mut job in jobs {
        if job.reply.is_closed() {
            continue;
        }
        id += 1;
        job.request["id"] = id.into();
        let response = exchange(&mut input, &mut output, &job.request, id);
        let failed = response.is_err();
        let _ = job
            .reply
            .send(response.unwrap_or_else(|error| Err(error.to_string())));
        if failed {
            break;
        }
    }
}

fn exchange(
    input: &mut impl Write,
    output: &mut impl BufRead,
    request: &Value,
    id: u64,
) -> io::Result<Reply> {
    serde_json::to_writer(&mut *input, request)?;
    input.write_all(b"\n")?;
    input.flush()?;
    let mut line = String::new();
    if output.read_line(&mut line)? == 0 {
        return Err(io::Error::new(
            io::ErrorKind::UnexpectedEof,
            "离线数据进程已退出",
        ));
    }
    let reply: WorkerReply = serde_json::from_str(&line)?;
    if reply.id != id {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "离线数据回复不匹配",
        ));
    }
    Ok(match reply.error {
        Some(error) => Err(error),
        None => Ok(reply.result.unwrap_or(Value::Null)),
    })
}

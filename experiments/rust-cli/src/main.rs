use std::{env, fs, process::ExitCode, thread};

fn main() -> ExitCode {
    let Some(path) = env::args_os().nth(1) else {
        eprintln!("expected an input file");
        return ExitCode::from(2);
    };
    if path == "--version" {
        println!(
            "count-lines {} {} {}",
            env!("CARGO_PKG_VERSION"),
            env::consts::OS,
            env::consts::ARCH
        );
        return ExitCode::SUCCESS;
    }

    // Exercise a real Darwin thread and filesystem operation on both CPUs.
    let result = thread::spawn(move || fs::read_to_string(path).map(|text| text.lines().count()));
    match result.join() {
        Ok(Ok(lines)) => {
            println!("{lines} lines");
            ExitCode::SUCCESS
        }
        Ok(Err(_)) => {
            eprintln!("could not read the input");
            ExitCode::FAILURE
        }
        Err(_) => {
            eprintln!("worker failed");
            ExitCode::FAILURE
        }
    }
}

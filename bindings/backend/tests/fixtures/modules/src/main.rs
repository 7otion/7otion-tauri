#[cfg(test)]
mod tests;
#[cfg(windows)]
mod win;
#[path = "elsewhere/odd.rs"]
mod renamed;

mod inline {
    pub mod x;
}

fn main() {}

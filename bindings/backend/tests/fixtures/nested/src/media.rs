pub mod probe;

mod codecs {
    #[derive(serde::Serialize)]
    pub struct Codec {
        pub name: String,
    }
}

pub use codecs::Codec;

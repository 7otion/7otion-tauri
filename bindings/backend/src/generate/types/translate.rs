//! A Rust type to a TypeScript type.

use syn::{Expr, ExprLit, GenericArgument, Lit, PathArguments, Type};

use super::{Found, Lookup, Scope, render};
use crate::generate::error::Error;
use crate::generate::model::{Ts, TypeRef};
use crate::generate::{Config, Container, Extern, PLATFORM_STRINGS};

/// The longest `[T; N]` written as a tuple of `N` items; a longer one is a list.
pub const TUPLE_ARRAY_MAX: usize = 8;

/// What a command's return type gives the promise.
enum Out {
    Ts(Ts),
    Result(Ts, Ts),
}

/// Translates types, and remembers every type of the app it met.
pub struct Translator<'a> {
    pub(super) config: &'a Config,
    pub(super) lookup: &'a dyn Lookup,
    refs: Vec<TypeRef>,
}

impl<'a> Translator<'a> {
    pub fn new(config: &'a Config, lookup: &'a dyn Lookup) -> Self {
        Self {
            config,
            lookup,
            refs: Vec::new(),
        }
    }

    /// The types of the app met since the last call.
    pub fn take_refs(&mut self) -> Vec<TypeRef> {
        std::mem::take(&mut self.refs)
    }

    /// A type anywhere but at the top of a command's return.
    pub fn ty(&mut self, scope: &Scope, ty: &Type) -> Result<Ts, Error> {
        match self.translate(scope, ty, false)? {
            Out::Ts(ts) => Ok(ts),
            Out::Result(..) => Err(result_misplaced(scope, ty)),
        }
    }

    /// A command's return type: what it resolves with, and what it rejects with.
    pub fn returns(&mut self, scope: &Scope, ty: &Type) -> Result<(Ts, Option<Ts>), Error> {
        Ok(match self.translate(scope, ty, true)? {
            Out::Ts(ts) => (ts, None),
            Out::Result(ok, error) => (ok, Some(error)),
        })
    }

    fn translate(&mut self, scope: &Scope, ty: &Type, returned: bool) -> Result<Out, Error> {
        let unsupported = |help| Error::Type {
            at: scope.at(ty),
            ty: render(ty),
            help,
        };
        Ok(Out::Ts(match ty {
            Type::Paren(inner) => return self.translate(scope, &inner.elem, returned),
            Type::Group(inner) => return self.translate(scope, &inner.elem, returned),
            Type::Reference(inner) => return self.translate(scope, &inner.elem, returned),
            Type::Slice(inner) => Ts::array(self.ty(scope, &inner.elem)?),
            Type::Array(inner) => {
                let element = self.ty(scope, &inner.elem)?;
                match array_len(&inner.len) {
                    Some(len) if (1..=TUPLE_ARRAY_MAX).contains(&len) => {
                        Ts::Tuple(vec![element; len])
                    }
                    _ => Ts::array(element),
                }
            }
            Type::Tuple(tuple) if tuple.elems.is_empty() => {
                if returned {
                    Ts::Void
                } else {
                    Ts::Null
                }
            }
            Type::Tuple(tuple) => Ts::Tuple(
                tuple
                    .elems
                    .iter()
                    .map(|elem| self.ty(scope, elem))
                    .collect::<Result<_, _>>()?,
            ),
            Type::Path(path) if path.qself.is_some() => {
                return Err(unsupported(
                    "a qualified path names no one type: name the type",
                ));
            }
            Type::Path(path) => return self.path(scope, ty, &path.path, returned),
            Type::Never(_) => return Err(unsupported("nothing comes back from `!`")),
            Type::FnPtr(_) => return Err(unsupported("a function is not data")),
            Type::ImplTrait(_) | Type::TraitObject(_) => {
                return Err(unsupported("a trait says nothing of the JSON: name a type"));
            }
            Type::Ptr(_) => return Err(unsupported("a raw pointer is not data")),
            Type::Macro(_) => {
                return Err(unsupported(
                    "the type a macro expands to is not read: write the type out",
                ));
            }
            _ => return Err(unsupported("the generator does not read this kind of type")),
        }))
    }

    fn path(
        &mut self,
        scope: &Scope,
        ty: &Type,
        path: &syn::Path,
        returned: bool,
    ) -> Result<Out, Error> {
        let at = scope.at(ty);
        if path.leading_colon.is_none() && path.segments.len() == 1 {
            let segment = &path.segments[0];
            let name = segment.ident.to_string();
            if let Some((_, ts)) = scope.params.iter().find(|(param, _)| *param == name) {
                return Ok(Out::Ts(ts.clone()));
            }
            if scope.unbound.contains(&name) {
                return Err(Error::Type {
                    at,
                    ty: name,
                    help: "a command's type parameter is not known to the webview: use a concrete type",
                });
            }
            if segment.arguments.is_none()
                && let Some(ts) = primitive(&name)
            {
                return Ok(Out::Ts(ts));
            }
        }
        let args = type_args(scope, ty, path)?;
        match self.lookup.find(&scope.module, path, &at)? {
            Found::Item(found) => {
                if !args.is_empty() {
                    return Err(Error::Generic {
                        at,
                        name: found.name,
                    });
                }
                self.refs.push(found.clone());
                Ok(Out::Ts(Ts::Named(found)))
            }
            Found::Alias(alias) => {
                if alias.params.len() != args.len() {
                    return Err(Error::Type {
                        at,
                        ty: render(ty),
                        help: "the alias is given another number of type arguments than it declares",
                    });
                }
                let mut params = Vec::new();
                for (param, arg) in alias.params.iter().zip(args) {
                    params.push((param.clone(), self.ty(scope, arg)?));
                }
                let alias = *alias;
                let inner = Scope {
                    module: alias.module,
                    file: alias.file,
                    params,
                    unbound: Vec::new(),
                };
                self.translate(&inner, &alias.ty, returned)
            }
            Found::Foreign(foreign) => self.foreign(scope, ty, &foreign, &args, returned),
        }
    }

    fn foreign(
        &mut self,
        scope: &Scope,
        ty: &Type,
        path: &str,
        args: &[&Type],
        returned: bool,
    ) -> Result<Out, Error> {
        let at = scope.at(ty);
        let Some(known) = self.config.extern_of(path) else {
            return Err(if PLATFORM_STRINGS.contains(&path) {
                Error::Type {
                    at,
                    ty: render(ty),
                    help: "it crosses as numbers, others on each platform: use a String or a PathBuf",
                }
            } else {
                Error::Foreign {
                    at,
                    path: path.to_owned(),
                }
            });
        };
        let container = match known {
            Extern::Type(ts) => return Ok(Out::Ts(ts.clone())),
            Extern::Container(container) => *container,
        };
        let arity = |count: &[usize]| {
            if count.contains(&args.len()) {
                Ok(())
            } else {
                Err(Error::Type {
                    at: at.clone(),
                    ty: render(ty),
                    help: "the container is given another number of type arguments than it takes",
                })
            }
        };
        Ok(Out::Ts(match container {
            Container::Option => {
                arity(&[1])?;
                Ts::nullable(self.ty(scope, args[0])?)
            }
            Container::List => {
                arity(&[1])?;
                Ts::array(self.ty(scope, args[0])?)
            }
            Container::Transparent => {
                arity(&[1])?;
                return self.translate(scope, args[0], returned);
            }
            Container::Map => {
                arity(&[2, 3])?;
                let key = match self.ty(scope, args[0])? {
                    Ts::String | Ts::Number => Ts::String,
                    key @ (Ts::Named(_) | Ts::Verbatim(_)) => key,
                    _ => {
                        return Err(Error::Type {
                            at,
                            ty: render(args[0]),
                            help: "a JSON object's keys are strings: key the map by a string, a number or a type of the app",
                        });
                    }
                };
                Ts::record(key, self.ty(scope, args[1])?)
            }
            Container::Result => {
                arity(&[2])?;
                if !returned {
                    return Err(result_misplaced(scope, ty));
                }
                let resolved = match self.translate(scope, args[0], true)? {
                    Out::Ts(ts) => ts,
                    Out::Result(..) => return Err(result_misplaced(scope, args[0])),
                };
                return Ok(Out::Result(resolved, self.ty(scope, args[1])?));
            }
        }))
    }
}

fn result_misplaced(scope: &Scope, ty: &Type) -> Error {
    Error::Type {
        at: scope.at(ty),
        ty: render(ty),
        help: "a Result crosses only as what a command returns: return it, or send an enum",
    }
}

/// The length of an array written as an integer literal.
fn array_len(len: &Expr) -> Option<usize> {
    match len {
        Expr::Lit(ExprLit {
            lit: Lit::Int(int), ..
        }) => int.base10_parse().ok(),
        Expr::Group(group) => array_len(&group.expr),
        Expr::Paren(paren) => array_len(&paren.expr),
        _ => None,
    }
}

fn primitive(name: &str) -> Option<Ts> {
    Some(match name {
        "i8" | "i16" | "i32" | "i64" | "i128" | "isize" | "u8" | "u16" | "u32" | "u64" | "u128"
        | "usize" | "f32" | "f64" => Ts::Number,
        "bool" => Ts::Boolean,
        "char" | "str" => Ts::String,
        _ => return None,
    })
}

/// The type arguments of a path's last segment, without its lifetimes.
pub(super) fn type_args<'t>(
    scope: &Scope,
    ty: &Type,
    path: &'t syn::Path,
) -> Result<Vec<&'t Type>, Error> {
    let mut args = Vec::new();
    for segment in &path.segments {
        match &segment.arguments {
            PathArguments::None => {}
            PathArguments::AngleBracketed(angle) => {
                for arg in &angle.args {
                    match arg {
                        GenericArgument::Lifetime(_) => {}
                        GenericArgument::Type(inner) => args.push(inner),
                        _ => {
                            return Err(Error::Type {
                                at: scope.at(ty),
                                ty: render(ty),
                                help: "only types and lifetimes are read as type arguments",
                            });
                        }
                    }
                }
            }
            PathArguments::Parenthesized(_) => {
                return Err(Error::Type {
                    at: scope.at(ty),
                    ty: render(ty),
                    help: "a function trait is not data",
                });
            }
        }
    }
    Ok(args)
}
